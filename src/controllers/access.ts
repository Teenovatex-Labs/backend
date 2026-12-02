import type { Response } from 'express';
import type { AuthRequest } from '../middleware/auth.js';
import { prisma } from '../db.js';
import { HttpError } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { INVITE_DAYS, newInvitation } from '../lib/admissions.js';
import { sendAccessInvitation } from '../lib/accessEmail.js';
import {
  approveRoleRequest,
  createApprovalForInvitation,
  createRoleApproval,
  getRoleApproval,
  listRoleApprovals,
  recordVetting,
  rejectApprovalForInvitation,
  rejectRoleRequest,
  requiresTwoAdminApproval,
  type VettingInput,
} from '../lib/roleApproval.js';
import type { InviteRole, Role, RoleApprovalStatus, RoleApprovalTarget } from '@prisma/client';

const accessRoles: Role[] = ['tutor', 'partner', 'moderator', 'admin'];
const approvalStatuses = new Set<string>(['pending', 'first_approved', 'approved', 'rejected']);
const approvalTargets = new Set<string>(['tutor', 'partner']);

export const listAccess = async (_req: AuthRequest, res: Response): Promise<void> => {
  const now = new Date();
  const [users, invitations, pendingApprovals, firstApprovedApprovals] = await Promise.all([
    prisma.user.findMany({
      where: { role: { in: accessRoles } },
      orderBy: { created_at: 'asc' },
      select: { id: true, username: true, email: true, role: true, email_verified: true, membership_status: true, suspended_until: true, created_at: true },
    }),
    prisma.invitation.findMany({
      where: { source: 'admin', role: { in: ['tutor', 'partner'] }, used_at: null, revoked_at: null, expires_at: { gt: now } },
      orderBy: { created_at: 'desc' },
      select: { id: true, email: true, role: true, expires_at: true, created_at: true },
    }),
    listRoleApprovals({ status: 'pending' }),
    listRoleApprovals({ status: 'first_approved' }),
  ]);

  res.json({
    items: users.map(({ email_verified, membership_status, suspended_until, ...user }) => ({
      ...user,
      status: suspended_until && suspended_until > now ? 'suspended' : !email_verified || membership_status !== 'active' ? 'pending' : 'active',
    })),
    pending_invites: invitations.map((invite) => ({ ...invite, status: 'pending' as const })),
    pending_approvals: [...pendingApprovals, ...firstApprovedApprovals].sort((a, b) => b.created_at.localeCompare(a.created_at)),
  });
};

export const createAccessInvite = async (req: AuthRequest, res: Response): Promise<void> => {
  const { email, role } = req.body as { email: string; role: Extract<InviteRole, 'tutor' | 'partner'> };
  const existingUser = await prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' }, email_verified: true },
    select: { id: true },
  });
  if (existingUser) throw new HttpError(409, 'ACCOUNT_EXISTS', 'This email already has a verified account');

  const invite = newInvitation();
  const created = await prisma.$transaction(async (tx) => {
    const pending = await tx.invitation.findFirst({
      where: { email, source: 'admin', role: { in: ['tutor', 'partner'] }, used_at: null, revoked_at: null, expires_at: { gt: new Date() } },
      select: { id: true },
    });
    if (pending) throw new HttpError(409, 'INVITE_EXISTS', 'An active access invitation already exists for this email');
    const row = await tx.invitation.create({
      data: { token_hash: invite.hash, email, role, source: 'admin', expires_at: invite.expires, created_by: req.userId },
      select: { id: true, email: true, role: true, expires_at: true, created_at: true },
    });
    await audit(req.userId!, 'access.invite', { type: 'invitation', id: row.id }, { role }, tx);
    let approval_id: string | null = null;
    if (requiresTwoAdminApproval(role)) {
      const approval = await createApprovalForInvitation(tx, row.id, role, req.userId!);
      approval_id = approval.id;
    }
    return { ...row, approval_id };
  });

  try {
    await sendAccessInvitation(email, role, invite.token, INVITE_DAYS);
  } catch (error) {
    console.error('Access invitation email failed:', error);
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.invitation.updateMany({
        where: { id: created.id, used_at: null, revoked_at: null },
        data: { revoked_at: new Date() },
      });
      if (count === 1) {
        await audit(req.userId!, 'access.revoke', { type: 'invitation', id: created.id }, { role, reason: 'email_failed' }, tx);
        if (requiresTwoAdminApproval(role)) {
          await rejectApprovalForInvitation(tx, created.id, req.userId!, 'email_failed');
        }
      }
    });
    throw new HttpError(502, 'EMAIL_FAILED', 'The invitation email could not be sent; the invitation was revoked');
  }

  res.status(201).json({ ...created, expires_at: created.expires_at.toISOString(), status: 'pending' });
};

export const revokeAccessInvite = async (req: AuthRequest, res: Response): Promise<void> => {
  const { id } = req.params as { id: string };
  const invite = await prisma.invitation.findFirst({
    where: { id, source: 'admin', role: { in: ['tutor', 'partner'] } },
    select: { id: true, role: true },
  });
  if (!invite) throw new HttpError(404, 'NOT_FOUND', 'Access invitation not found');

  const revokedAt = new Date();
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.invitation.updateMany({
      where: { id, used_at: null, revoked_at: null },
      data: { revoked_at: revokedAt },
    });
    if (count !== 1) throw new HttpError(409, 'INVITE_UNAVAILABLE', 'This invitation has already been used or revoked');
    await audit(req.userId!, 'access.revoke', { type: 'invitation', id }, { role: invite.role }, tx);
    if (requiresTwoAdminApproval(invite.role)) {
      await rejectApprovalForInvitation(tx, id, req.userId!, 'invitation_revoked');
    }
  });

  res.json({ id, revoked_at: revokedAt.toISOString() });
};

export const listApprovals = async (req: AuthRequest, res: Response): Promise<void> => {
  const rawStatus = typeof req.query.status === 'string' ? req.query.status : undefined;
  const rawRole = typeof req.query.role === 'string' ? req.query.role : undefined;
  const status = rawStatus && approvalStatuses.has(rawStatus) ? (rawStatus as RoleApprovalStatus) : undefined;
  const role = rawRole && approvalTargets.has(rawRole) ? (rawRole as RoleApprovalTarget) : undefined;
  const items = await listRoleApprovals({ status, role });
  res.json({ items });
};

export const createApproval = async (req: AuthRequest, res: Response): Promise<void> => {
  const { user_id, role } = req.body as { user_id: string; role: RoleApprovalTarget };
  const approval = await createRoleApproval(req.userId!, user_id, role);
  res.status(201).json(approval);
};

export const getApproval = async (req: AuthRequest, res: Response): Promise<void> => {
  const approval = await getRoleApproval(String(req.params.id));
  res.json(approval);
};

export const recordApprovalVetting = async (req: AuthRequest, res: Response): Promise<void> => {
  const approval = await recordVetting(req.userId!, String(req.params.id), req.body as VettingInput);
  res.json(approval);
};

export const approveApproval = async (req: AuthRequest, res: Response): Promise<void> => {
  const approval = await approveRoleRequest(req.userId!, String(req.params.id));
  res.json(approval);
};

export const rejectApproval = async (req: AuthRequest, res: Response): Promise<void> => {
  const { reason } = req.body as { reason: string };
  const approval = await rejectRoleRequest(req.userId!, String(req.params.id), reason);
  res.json(approval);
};
