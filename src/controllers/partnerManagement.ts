import type { Response } from 'express';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import type { AuthRequest } from '../middleware/auth.js';
import { partnerViewsQuerySchema, updatePartnerProfileSchema } from '../schemas/partner.js';
import { prisma } from '../db.js';
import { assertCanManage } from '../lib/rank.js';

export const getPartnerMe = async (req: AuthRequest, res: Response): Promise<void> => {
  const profile = await prisma.partnerProfile.findUnique({
    where: { user_id: req.userId! },
    select: { organization: true, kind: true, approved_by: true, approved_at: true },
  });
  if (!profile?.approved_by || !profile.approved_at) {
    throw new HttpError(403, 'PARTNER_PROFILE_REQUIRED', 'An approved partner profile is required to access this resource');
  }
  res.json({ profile: { organization: profile.organization, kind: profile.kind, approved_at: profile.approved_at } });
};

export const listPartnerProfiles = async (req: AuthRequest, res: Response): Promise<void> => {
  const profiles = await prisma.partnerProfile.findMany({
    orderBy: [{ created_at: 'desc' }, { user_id: 'asc' }],
    select: {
      user_id: true,
      organization: true,
      kind: true,
      approved_by: true,
      approved_at: true,
      created_at: true,
      user: { select: { username: true, email: true } },
    },
  });
  await audit(req.userId!, 'partner.profile.list', { type: 'endpoint', id: '/admin/partners' });
  res.json({ items: profiles });
};

export const updatePartnerProfile = async (req: AuthRequest, res: Response): Promise<void> => {
  const { userId } = req.params;
  if (typeof userId !== 'string') throw new HttpError(400, 'VALIDATION_ERROR', 'A single partner user ID is required');

  const parsed = updatePartnerProfileSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid partner profile');

  const profile = await prisma.partnerProfile.findUnique({ where: { user_id: userId }, select: { user_id: true } });
  if (!profile) throw new HttpError(404, 'NOT_FOUND', 'Partner profile not found');
  await assertCanManage(req.userId!, userId);

  const updated = await prisma.$transaction(async (tx) => {
    const changed = await tx.partnerProfile.update({ where: { user_id: userId }, data: parsed.data });
    await audit(req.userId!, 'partner.profile.update', { type: 'partner_profile', id: userId }, parsed.data, tx);
    return changed;
  });
  res.json({ profile: updated });
};

export const listPartnerViews = async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = partnerViewsQuerySchema.safeParse(req.query);
  if (!parsed.success) throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid pagination options');
  const { limit, cursor } = parsed.data;

  if (cursor) {
    const cursorRow = await prisma.auditLog.findFirst({ where: { id: cursor, action: 'partner.view' }, select: { id: true } });
    if (!cursorRow) throw new HttpError(400, 'INVALID_CURSOR', 'The cursor does not identify a partner view');
  }

  const rows = await prisma.auditLog.findMany({
    where: { action: 'partner.view' },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    select: { id: true, actor_id: true, target_id: true, created_at: true },
  });
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  const actorIds = [...new Set(items.map((row) => row.actor_id).filter((id): id is string => id !== null))];
  const actors = actorIds.length
    ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, username: true, email: true } })
    : [];
  const actorsById = new Map(actors.map((actor) => [actor.id, actor]));

  await audit(req.userId!, 'partner.views.list', { type: 'endpoint', id: '/admin/partner-views' });
  res.json({
    items: items.map((row) => ({
      id: row.id,
      actor_id: row.actor_id,
      actor: row.actor_id ? actorsById.get(row.actor_id) ?? null : null,
      endpoint: row.target_id,
      viewed_at: row.created_at,
    })),
    next_cursor: hasMore ? items[items.length - 1]!.id : null,
  });
};
