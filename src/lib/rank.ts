import type { Role } from '@prisma/client';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { HttpError } from './errors.js';

/**
 * Who outranks whom. Permissions (lib/permissions.ts) say what a role may do; this says to whom.
 * Highest first: super admin, admin, moderator, tutor and partner, then mentor and member.
 */
const RANK: Record<Role, number> = { member: 1, mentor: 1, tutor: 2, partner: 2, moderator: 3, admin: 4 };
const SUPER_ADMIN_RANK = 5;

export type Ranked = { id: string; role: Role; email: string; email_verified: boolean };
export const rankedSelect = { id: true, role: true, email: true, email_verified: true } as const;

/** An unverified address proves nothing, so it never counts. */
export const isSuperAdmin = (u: { email: string; email_verified: boolean }): boolean =>
  u.email_verified && u.email.toLowerCase() === config.superAdminEmail;

const rankOf = (u: Ranked): number => (isSuperAdmin(u) ? SUPER_ADMIN_RANK : RANK[u.role]);

/** True when granting `role` would not take rank away from this account. */
export const keepsRank = (u: Ranked, role: Role): boolean => rankOf(u) <= RANK[role];

/**
 * Account actions (role, suspension, membership, clearance, badges). The super admin may act on anyone,
 * admins on everyone below admin, and moderators on members and mentors only.
 */
export const canManage = (actor: Ranked, target: Ranked): boolean => {
  const mine = rankOf(actor);
  if (mine === SUPER_ADMIN_RANK) return true;
  if (mine === RANK.moderator) return rankOf(target) === RANK.member;
  return mine === RANK.admin && rankOf(target) < RANK.admin;
};

/** Content is looser than accounts: staff may also moderate their peers' posts, except between admins. */
const canModerate = (actor: Ranked, author: Ranked): boolean =>
  actor.id === author.id ||
  rankOf(actor) === SUPER_ADMIN_RANK ||
  (rankOf(author) <= rankOf(actor) && rankOf(author) < RANK.admin);

/** A report closes for good when dismissed, so nobody dismisses one about themselves or someone above. */
export const canDismiss = (actor: Ranked, about: Ranked): boolean =>
  rankOf(actor) === SUPER_ADMIN_RANK || (actor.id !== about.id && canModerate(actor, about));

const pair = async (actorId: string, targetId: string) => {
  const [actor, target] = await Promise.all([
    prisma.user.findUnique({ where: { id: actorId }, select: rankedSelect }),
    prisma.user.findUnique({ where: { id: targetId }, select: rankedSelect }),
  ]);
  if (!actor) throw new HttpError(401, 'UNAUTHORIZED', 'Unauthorized');
  if (!target) throw new HttpError(404, 'NOT_FOUND', 'Member not found');
  return { actor, target };
};

/** Each action has its own rule about acting on yourself, so that case is left to the caller. */
export const assertCanManage = async (actorId: string, targetId: string): Promise<void> => {
  if (actorId === targetId) return;
  const { actor, target } = await pair(actorId, targetId);
  if (!canManage(actor, target)) throw new HttpError(403, 'FORBIDDEN', 'You cannot act on an account that ranks at or above yours');
};

export const assertCanModerate = async (actorId: string, authorId: string): Promise<void> => {
  const { actor, target } = await pair(actorId, authorId);
  if (!canModerate(actor, target)) throw new HttpError(403, 'FORBIDDEN', "You cannot moderate this person's content");
};

/**
 * For things a person posted, runs or decided that staff otherwise share (events, announcements, classes,
 * earlier moderation): peers may still act, anyone ranking lower may not.
 */
export const assertNotOutranked = async (actorId: string, ownerId: string | null): Promise<void> => {
  if (!ownerId || ownerId === actorId) return;
  const [actor, owner] = await Promise.all([
    prisma.user.findUnique({ where: { id: actorId }, select: rankedSelect }),
    prisma.user.findUnique({ where: { id: ownerId }, select: rankedSelect }),
  ]);
  if (!actor) throw new HttpError(401, 'UNAUTHORIZED', 'Unauthorized');
  // A deleted account has no rank left to protect.
  if (owner && rankOf(owner) > rankOf(actor)) throw new HttpError(403, 'FORBIDDEN', 'This belongs to someone who ranks above you');
};

export const assertCanDismiss = async (actorId: string, aboutId: string): Promise<void> => {
  const about = await prisma.user.findUnique({ where: { id: aboutId }, select: rankedSelect });
  // Nobody is left to protect once the account is gone.
  if (!about) return;
  const actor = await prisma.user.findUniqueOrThrow({ where: { id: actorId }, select: rankedSelect });
  if (!canDismiss(actor, about)) throw new HttpError(403, 'FORBIDDEN', 'You cannot dismiss a report about yourself or someone who ranks above you');
};

export const assertSuperAdmin = async (actorId: string): Promise<void> => {
  const actor = await prisma.user.findUnique({ where: { id: actorId }, select: rankedSelect });
  if (!actor || !isSuperAdmin(actor)) throw new HttpError(403, 'FORBIDDEN', 'Only the super admin can do this');
};

/** A running suspension can only be lifted or changed by someone ranking at least as high as who set it. */
export const assertCanChangeSuspension = async (actorId: string, targetId: string): Promise<void> => {
  const target = await prisma.user.findUnique({ where: { id: targetId }, select: { suspended_until: true, suspended_by: true } });
  if (target?.suspended_until && target.suspended_until > new Date()) await assertNotOutranked(actorId, target.suspended_by);
};
