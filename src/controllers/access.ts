import type { Response } from 'express';
import type { AuthRequest } from '../middleware/auth.js';
import { prisma } from '../db.js';
import { HttpError } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { INVITE_DAYS, newInvitation } from '../lib/admissions.js';
import { sendAccessInvitation } from '../lib/accessEmail.js';
import type { InviteRole, Role } from '@prisma/client';

const accessRoles: Role[] = ['tutor', 'partner', 'moderator', 'admin'];

export const listAccess = async (_req: AuthRequest, res: Response): Promise<void> => {
  const now = new Date();
  const [users, invitations] = await Promise.all([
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
  ]);

  res.json({
    items: users.map(({ email_verified, membership_status, suspended_until, ...user }) => ({
      ...user,
      status: suspended_until && suspended_until > now ? 'suspended' : !email_verified || membership_status !== 'active' ? 'pending' : 'active',
    })),
    pending_invites: invitations.map((invite) => ({ ...invite, status: 'pending' as const })),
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
    return row;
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
  });

  res.json({ id, revoked_at: revokedAt.toISOString() });
};
