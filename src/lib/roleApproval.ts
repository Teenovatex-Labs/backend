import { Prisma, type Invitation, type Role, type RoleApprovalStatus, type RoleApprovalTarget } from '@prisma/client';
import { prisma } from '../db.js';
import { ageOn } from './age.js';
import { audit } from './audit.js';
import { HttpError } from './errors.js';
import { keepsRank, rankedSelect } from './rank.js';

/** Roles currently wired into the two-admin vetting and approval workflow. */
const TWO_ADMIN_APPROVAL_ROLES: readonly RoleApprovalTarget[] = ['tutor', 'partner'];

export const requiresTwoAdminApproval = (role: string): role is RoleApprovalTarget =>
  (TWO_ADMIN_APPROVAL_ROLES as readonly string[]).includes(role);

export type VettingReferenceInput = {
  name: string;
  relationship: string;
  contact: string;
  is_adult: boolean;
  verified_at?: string;
  note?: string;
};

export type VettingInput = {
  photo_id: {
    type: string;
    checked_at: string;
    checked_by?: string;
  };
  references: VettingReferenceInput[];
  code_of_conduct: {
    accepted: true;
    accepted_at?: string;
  };
  police_clearance?: {
    checked?: true;
    checked_at: string;
    note?: string;
  } | null;
};

const approvalInclude = {
  user: {
    select: {
      id: true,
      username: true,
      email: true,
      role: true,
      email_verified: true,
      membership_status: true,
      birth_date: true,
    },
  },
  invitation: {
    select: {
      id: true,
      email: true,
      expires_at: true,
      used_at: true,
      revoked_at: true,
    },
  },
  vetting: true,
} as const;

type LoadedApproval = Prisma.RoleApprovalRequestGetPayload<{ include: typeof approvalInclude }>;

const parseDateInput = (value: string): Date =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00.000Z`) : new Date(value);

const lockApprovalRow = async (tx: Prisma.TransactionClient, id: string): Promise<void> => {
  await tx.$queryRaw`SELECT id FROM role_approval_requests WHERE id = ${id} FOR UPDATE`;
};

const validatePoliceClearanceEligibility = (
  targetRole: RoleApprovalTarget,
  user: { birth_date: Date | null } | null
): void => {
  if (targetRole !== 'tutor') {
    throw new HttpError(422, 'POLICE_CLEARANCE_NOT_ELIGIBLE', 'Police clearance is only applicable to tutors aged 18 or over');
  }
  if (!user?.birth_date) {
    throw new HttpError(422, 'AGE_UNKNOWN', 'A confirmed birth date is required before recording police clearance');
  }
  if (ageOn(user.birth_date) < 18) {
    throw new HttpError(422, 'POLICE_CLEARANCE_NOT_ELIGIBLE', 'Police clearance is optional and allowed only for tutors aged 18 or over');
  }
};

const validateStoredVetting = (approval: LoadedApproval): void => {
  const vetting = approval.vetting;
  if (!vetting) {
    throw new HttpError(409, 'VETTING_REQUIRED', 'Vetting checks must be recorded before approval');
  }
  const refs = Array.isArray(vetting.references) ? (vetting.references as VettingReferenceInput[]) : [];
  if (refs.length < 2 || !refs.some((ref) => ref && ref.is_adult === true)) {
    throw new HttpError(409, 'VETTING_INCOMPLETE', 'At least two references (including one adult) are required');
  }
  if (!vetting.code_of_conduct_accepted || !vetting.photo_id_type || !vetting.photo_id_checked_by) {
    throw new HttpError(409, 'VETTING_INCOMPLETE', 'Photo ID check and code of conduct acceptance are required');
  }
  if (vetting.police_clearance_checked) {
    validatePoliceClearanceEligibility(approval.target_role, approval.user);
  }
};

const approvePartnerProfile = async (
  tx: Prisma.TransactionClient,
  userId: string,
  approvedBy: string,
  approvedAt: Date
): Promise<void> => {
  await tx.partnerProfile.upsert({
    where: { user_id: userId },
    create: { user_id: userId, approved_by: approvedBy, approved_at: approvedAt },
    update: { approved_by: approvedBy, approved_at: approvedAt },
  });
};

export const formatRoleApproval = (approval: LoadedApproval) => ({
  id: approval.id,
  target_role: approval.target_role,
  status: approval.status,
  user_id: approval.user_id,
  invitation_id: approval.invitation_id,
  requested_by: approval.requested_by,
  first_approved_by: approval.first_approved_by,
  first_approved_at: approval.first_approved_at?.toISOString() ?? null,
  second_approved_by: approval.second_approved_by,
  second_approved_at: approval.second_approved_at?.toISOString() ?? null,
  rejected_by: approval.rejected_by,
  rejected_at: approval.rejected_at?.toISOString() ?? null,
  rejection_reason: approval.rejection_reason,
  applied_at: approval.applied_at?.toISOString() ?? null,
  created_at: approval.created_at.toISOString(),
  updated_at: approval.updated_at.toISOString(),
  candidate: approval.user
    ? {
        id: approval.user.id,
        username: approval.user.username,
        email: approval.user.email,
        role: approval.user.role,
        email_verified: approval.user.email_verified,
        age_18_plus: approval.user.birth_date ? ageOn(approval.user.birth_date) >= 18 : null,
      }
    : approval.invitation
      ? { email: approval.invitation.email }
      : null,
  vetting: approval.vetting
    ? {
        id: approval.vetting.id,
        photo_id: {
          type: approval.vetting.photo_id_type,
          checked_at: approval.vetting.photo_id_checked_at.toISOString(),
          checked_by: approval.vetting.photo_id_checked_by,
        },
        references: approval.vetting.references,
        code_of_conduct: {
          accepted: approval.vetting.code_of_conduct_accepted,
          accepted_at: approval.vetting.code_of_conduct_at.toISOString(),
        },
        police_clearance: {
          checked: approval.vetting.police_clearance_checked,
          checked_at: approval.vetting.police_clearance_checked_at?.toISOString() ?? null,
          note: approval.vetting.police_clearance_note,
        },
        recorded_by: approval.vetting.recorded_by,
        recorded_at: approval.vetting.recorded_at.toISOString(),
        updated_at: approval.vetting.updated_at.toISOString(),
      }
    : null,
});

/** Creates a pending approval request when a gated role invitation is issued. */
export const createApprovalForInvitation = async (
  tx: Prisma.TransactionClient,
  invitationId: string,
  targetRole: RoleApprovalTarget,
  requestedBy: string
) =>
  tx.roleApprovalRequest.create({
    data: {
      target_role: targetRole,
      invitation_id: invitationId,
      requested_by: requestedBy,
      status: 'pending',
    },
  });

/** Rejects an open approval request when its underlying invitation is revoked or fails delivery. */
export const rejectApprovalForInvitation = async (
  tx: Prisma.TransactionClient,
  invitationId: string,
  actorId: string,
  reason: string
): Promise<void> => {
  const existing = await tx.roleApprovalRequest.findUnique({
    where: { invitation_id: invitationId },
    select: { id: true, status: true, target_role: true, user_id: true },
  });
  if (!existing || existing.status === 'approved' || existing.status === 'rejected') return;

  const now = new Date();
  const { count } = await tx.roleApprovalRequest.updateMany({
    where: { id: existing.id, status: { in: ['pending', 'first_approved'] } },
    data: { status: 'rejected', rejected_by: actorId, rejected_at: now, rejection_reason: reason },
  });
  if (count === 1) {
    await audit(
      actorId,
      'role_approval.reject',
      { type: 'role_approval', id: existing.id },
      { target_role: existing.target_role, user_id: existing.user_id, reason },
      tx
    );
  }
};

/**
 * Links an accepted gated-role invitation to the verified user and applies the role ONLY if
 * two-admin approval has already completed. Otherwise the user keeps their current role and
 * enters/continues pending approval.
 */
export const handleGatedInviteAcceptance = async (
  tx: Prisma.TransactionClient,
  invite: Pick<Invitation, 'id' | 'role' | 'created_by'>,
  user: { id: string; role: Role; email_verified: boolean; membership_status: string }
): Promise<{ applied: boolean; approvalId: string }> => {
  const targetRole = invite.role as RoleApprovalTarget;
  let approval = await tx.roleApprovalRequest.findUnique({
    where: { invitation_id: invite.id },
    include: { vetting: true, user: { select: { birth_date: true } } },
  });

  if (!approval) {
    approval = await tx.roleApprovalRequest.create({
      data: {
        target_role: targetRole,
        invitation_id: invite.id,
        user_id: user.id,
        requested_by: invite.created_by,
        status: 'pending',
      },
      include: { vetting: true, user: { select: { birth_date: true } } },
    });
  } else if (!approval.user_id) {
    approval = await tx.roleApprovalRequest.update({
      where: { id: approval.id },
      data: { user_id: user.id },
      include: { vetting: true, user: { select: { birth_date: true } } },
    });
  }

  const current = await tx.user.findUniqueOrThrow({ where: { id: user.id }, select: rankedSelect });
  if (approval.status === 'approved' && user.email_verified && user.membership_status !== 'removed' && keepsRank(current, targetRole)) {
    const now = new Date();
    await tx.user.update({ where: { id: user.id }, data: { role: targetRole } });
    if (targetRole === 'partner') {
      if (!approval.second_approved_by) {
        throw new HttpError(409, 'BAD_STATE', 'Approved partner role request is missing its second approver');
      }
      await approvePartnerProfile(tx, user.id, approval.second_approved_by, now);
    }
    await tx.roleApprovalRequest.update({ where: { id: approval.id }, data: { applied_at: now } });
    await audit(
      approval.second_approved_by,
      'role_approval.apply',
      { type: 'user', id: user.id },
      { approval_id: approval.id, from: user.role, to: targetRole, via: 'invite_accept' },
      tx
    );
    return { applied: true, approvalId: approval.id };
  }

  return { applied: false, approvalId: approval.id };
};

export const listRoleApprovals = async (filters: { status?: RoleApprovalStatus; role?: RoleApprovalTarget }) => {
  const items = await prisma.roleApprovalRequest.findMany({
    where: {
      ...(filters.status && { status: filters.status }),
      ...(filters.role && { target_role: filters.role }),
    },
    include: approvalInclude,
    orderBy: { created_at: 'desc' },
  });
  return items.map(formatRoleApproval);
};

export const getRoleApproval = async (id: string) => {
  const item = await prisma.roleApprovalRequest.findUnique({ where: { id }, include: approvalInclude });
  if (!item) throw new HttpError(404, 'NOT_FOUND', 'Role approval request not found');
  return formatRoleApproval(item);
};

export const createRoleApproval = async (actorId: string, userId: string, targetRole: RoleApprovalTarget) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { ...rankedSelect, membership_status: true },
  });
  if (!user) throw new HttpError(404, 'NOT_FOUND', 'Member not found');
  if (!keepsRank(user, targetRole)) throw new HttpError(409, 'WOULD_DEMOTE', `Granting ${targetRole} would lower this account's rank`);
  if (!user.email_verified) throw new HttpError(409, 'EMAIL_NOT_VERIFIED', 'The member must verify their email before requesting a role upgrade');
  if (user.membership_status === 'removed') throw new HttpError(409, 'ACCOUNT_REMOVED', 'Removed accounts cannot be granted a role');
  if (user.role === targetRole && targetRole !== 'partner') {
    throw new HttpError(409, 'ALREADY_HAS_ROLE', `Member already has the ${targetRole} role`);
  }

  try {
    const createdId = await prisma.$transaction(async (tx) => {
      if (user.role === 'partner' && targetRole === 'partner') {
        const profile = await tx.partnerProfile.findUnique({
          where: { user_id: userId },
          select: { approved_by: true, approved_at: true },
        });
        if (profile?.approved_by && profile.approved_at) {
          throw new HttpError(409, 'ALREADY_HAS_ROLE', 'Member already has an approved partner profile');
        }
      }

      const open = await tx.roleApprovalRequest.findFirst({
        where: { user_id: userId, target_role: targetRole, status: { in: ['pending', 'first_approved'] } },
        select: { id: true },
      });
      if (open) throw new HttpError(409, 'APPROVAL_EXISTS', 'An open role approval request already exists for this user and role');

      const row = await tx.roleApprovalRequest.create({
        data: { target_role: targetRole, user_id: userId, requested_by: actorId, status: 'pending' },
      });
      await audit(actorId, 'role_approval.request', { type: 'role_approval', id: row.id }, { target_role: targetRole, user_id: userId }, tx);
      return row.id;
    });
    return getRoleApproval(createdId);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new HttpError(409, 'APPROVAL_EXISTS', 'An open role approval request already exists for this user and role');
    }
    throw err;
  }
};

export const recordVetting = async (actorId: string, approvalId: string, input: VettingInput) => {
  const checkedById = input.photo_id.checked_by ?? actorId;
  const checker = await prisma.user.findUnique({ where: { id: checkedById }, select: { id: true, role: true } });
  if (!checker || checker.role !== 'admin') {
    throw new HttpError(422, 'INVALID_CHECKER', 'Photo ID checker must be an admin account');
  }

  await prisma.$transaction(async (tx) => {
    await lockApprovalRow(tx, approvalId);
    const approval = await tx.roleApprovalRequest.findUnique({
      where: { id: approvalId },
      include: approvalInclude,
    });
    if (!approval) throw new HttpError(404, 'NOT_FOUND', 'Role approval request not found');
    if (approval.user_id && (approval.user_id === actorId || approval.user_id === checkedById)) {
      throw new HttpError(403, 'SELF_VETTING_FORBIDDEN', 'You cannot record vetting checks for yourself');
    }
    if (approval.status !== 'pending') {
      throw new HttpError(409, 'BAD_STATE', 'Vetting checks can only be recorded while the approval request is pending');
    }

    const policeClearance = input.police_clearance ?? null;
    if (policeClearance) {
      validatePoliceClearanceEligibility(approval.target_role, approval.user);
    }

    const photoCheckedAt = parseDateInput(input.photo_id.checked_at);
    const codeOfConductAt = input.code_of_conduct.accepted_at ? parseDateInput(input.code_of_conduct.accepted_at) : new Date();
    const policeCheckedAt = policeClearance ? parseDateInput(policeClearance.checked_at) : null;
    const now = new Date();

    const data = {
      photo_id_type: input.photo_id.type,
      photo_id_checked_at: photoCheckedAt,
      photo_id_checked_by: checkedById,
      references: input.references as unknown as Prisma.InputJsonValue,
      code_of_conduct_accepted: true,
      code_of_conduct_at: codeOfConductAt,
      police_clearance_checked: Boolean(policeClearance),
      police_clearance_checked_at: policeCheckedAt,
      police_clearance_note: policeClearance?.note ?? null,
      recorded_by: actorId,
      recorded_at: now,
    };

    await tx.roleVettingCheck.upsert({
      where: { approval_id: approvalId },
      create: { approval_id: approvalId, ...data },
      update: data,
    });

    // Audit metadata never includes reference PII, notes, or any ID image/copy.
    await audit(
      actorId,
      'role_approval.vetting_recorded',
      { type: 'role_approval', id: approvalId },
      {
        target_role: approval.target_role,
        user_id: approval.user_id,
        photo_id_type: input.photo_id.type,
        photo_id_checked_at: photoCheckedAt.toISOString(),
        photo_id_checked_by: checkedById,
        reference_count: input.references.length,
        adult_reference_count: input.references.filter((ref) => ref.is_adult).length,
        code_of_conduct_accepted: true,
        police_clearance_checked: Boolean(policeClearance),
      },
      tx
    );
  });

  return getRoleApproval(approvalId);
};

export const approveRoleRequest = async (actorId: string, approvalId: string) => {
  await prisma.$transaction(async (tx) => {
    await lockApprovalRow(tx, approvalId);
    const approval = await tx.roleApprovalRequest.findUnique({
      where: { id: approvalId },
      include: approvalInclude,
    });
    if (!approval) throw new HttpError(404, 'NOT_FOUND', 'Role approval request not found');
    if (approval.user_id && approval.user_id === actorId) {
      throw new HttpError(403, 'SELF_APPROVAL_FORBIDDEN', 'You cannot approve your own role request');
    }
    if (approval.status === 'approved') {
      throw new HttpError(409, 'ALREADY_APPROVED', 'This role request has already been approved');
    }
    if (approval.status === 'rejected') {
      throw new HttpError(409, 'BAD_STATE', 'A rejected role request cannot be approved');
    }

    validateStoredVetting(approval);
    if (approval.user && !keepsRank(approval.user, approval.target_role)) {
      throw new HttpError(409, 'WOULD_DEMOTE', `Granting ${approval.target_role} would lower this account's rank`);
    }
    const now = new Date();

    if (approval.status === 'pending') {
      const { count } = await tx.roleApprovalRequest.updateMany({
        where: { id: approvalId, status: 'pending' },
        data: { status: 'first_approved', first_approved_by: actorId, first_approved_at: now },
      });
      if (count !== 1) throw new HttpError(409, 'BAD_STATE', 'Role approval state changed; retry');

      await audit(
        actorId,
        'role_approval.first_approve',
        { type: 'role_approval', id: approvalId },
        { target_role: approval.target_role, user_id: approval.user_id },
        tx
      );
      return;
    }

    // Second approval: must be a different admin from both the first approver and the vetting recorder/checker.
    if (approval.first_approved_by === actorId) {
      throw new HttpError(403, 'SECOND_ADMIN_REQUIRED', 'A second, different admin must approve this role');
    }
    if (approval.vetting!.recorded_by === actorId || approval.vetting!.photo_id_checked_by === actorId) {
      throw new HttpError(
        403,
        'SECOND_ADMIN_REQUIRED',
        'The second approving admin must not be the admin who recorded or checked the vetting'
      );
    }

    const { count } = await tx.roleApprovalRequest.updateMany({
      where: { id: approvalId, status: 'first_approved', first_approved_by: { not: actorId } },
      data: { status: 'approved', second_approved_by: actorId, second_approved_at: now },
    });
    if (count !== 1) throw new HttpError(409, 'BAD_STATE', 'Role approval state changed; retry');

    await audit(
      actorId,
      'role_approval.second_approve',
      { type: 'role_approval', id: approvalId },
      { target_role: approval.target_role, user_id: approval.user_id, first_approved_by: approval.first_approved_by },
      tx
    );

    if (approval.user && approval.user.email_verified && approval.user.membership_status !== 'removed') {
      await tx.user.update({
        where: { id: approval.user.id },
        data: { role: approval.target_role },
      });
      if (approval.target_role === 'partner') {
        await approvePartnerProfile(tx, approval.user.id, actorId, now);
      }
      await tx.roleApprovalRequest.update({
        where: { id: approvalId },
        data: { applied_at: now },
      });
      await audit(
        actorId,
        'role_approval.apply',
        { type: 'user', id: approval.user.id },
        {
          approval_id: approvalId,
          from: approval.user.role,
          to: approval.target_role,
          first_approved_by: approval.first_approved_by,
          second_approved_by: actorId,
        },
        tx
      );
    }
  });

  return getRoleApproval(approvalId);
};

export const rejectRoleRequest = async (actorId: string, approvalId: string, reason: string) => {
  await prisma.$transaction(async (tx) => {
    await lockApprovalRow(tx, approvalId);
    const approval = await tx.roleApprovalRequest.findUnique({
      where: { id: approvalId },
      select: { id: true, status: true, target_role: true, user_id: true, invitation_id: true },
    });
    if (!approval) throw new HttpError(404, 'NOT_FOUND', 'Role approval request not found');
    if (approval.status === 'approved' || approval.status === 'rejected') {
      throw new HttpError(409, 'BAD_STATE', 'This role approval request is already finalized');
    }

    const now = new Date();
    const { count } = await tx.roleApprovalRequest.updateMany({
      where: { id: approvalId, status: { in: ['pending', 'first_approved'] } },
      data: { status: 'rejected', rejected_by: actorId, rejected_at: now, rejection_reason: reason },
    });
    if (count !== 1) throw new HttpError(409, 'BAD_STATE', 'Role approval state changed; retry');

    if (approval.invitation_id) {
      await tx.invitation.updateMany({
        where: { id: approval.invitation_id, used_at: null, revoked_at: null },
        data: { revoked_at: now },
      });
    }

    await audit(
      actorId,
      'role_approval.reject',
      { type: 'role_approval', id: approvalId },
      { target_role: approval.target_role, user_id: approval.user_id, reason },
      tx
    );
  });

  return getRoleApproval(approvalId);
};
