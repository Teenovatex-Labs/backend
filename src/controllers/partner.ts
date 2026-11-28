import type { Response } from 'express';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { getPartnerMetrics } from '../lib/partnerMetrics.js';
import type { AuthRequest } from '../middleware/auth.js';
import {
  createPartnerInquirySchema,
  listPartnerInquiriesQuerySchema,
  partnerImpactResponseSchema,
  updatePartnerInquirySchema,
} from '../schemas/partner.js';
import { prisma } from '../db.js';

const showcaseSelect = {
  slug: true,
  name: true,
  short_description: true,
  category: true,
  cover_url: true,
  tags: true,
  demo_url: true,
  github_url: true,
  tx_post_url: true,
  user: { select: { username: true, settings: { select: { public_profile: true } } } },
} as const;

type ShowcaseProject = {
  slug: string;
  name: string;
  short_description: string;
  category: string;
  cover_url: string | null;
  tags: string[];
  demo_url: string | null;
  github_url: string | null;
  tx_post_url: string | null;
  user: { username: string; settings: { public_profile: boolean } | null };
};

const toShowcaseProject = (project: ShowcaseProject) => ({
  slug: project.slug,
  name: project.name,
  short_description: project.short_description,
  category: project.category,
  cover_url: project.cover_url,
  tags: project.tags,
  demo_url: project.demo_url,
  github_url: project.github_url,
  tx_post_url: project.tx_post_url,
  display_name: project.user.settings?.public_profile === true ? project.user.username : 'a TeenovateX builder',
});

export const getPartnerImpact = async (req: AuthRequest, res: Response): Promise<void> => {
  const impact = partnerImpactResponseSchema.parse(await getPartnerMetrics());
  res.json(impact);
};

export const getPartnerShowcase = async (_req: AuthRequest, res: Response): Promise<void> => {
  const projects = await prisma.project.findMany({
    where: { showcase_opt_in: true, hidden: false, user: { is: { role: 'member', membership_status: 'active' } } },
    orderBy: { showcase_opted_in_at: 'desc' },
    select: showcaseSelect,
  });
  res.json({ projects: projects.map(toShowcaseProject) });
};

export const getPartnerShowcaseProject = async (req: AuthRequest, res: Response): Promise<void> => {
  const { slug } = req.params;
  if (typeof slug !== 'string') {
    res.status(400).json({ error: 'Invalid project slug', code: 'VALIDATION_ERROR' });
    return;
  }
  const project = await prisma.project.findFirst({
    where: { slug, showcase_opt_in: true, hidden: false, user: { is: { role: 'member', membership_status: 'active' } } },
    select: showcaseSelect,
  });
  if (!project) {
    res.status(404).json({ error: 'Showcase project not found', code: 'NOT_FOUND' });
    return;
  }
  res.json({ project: toShowcaseProject(project) });
};

export const createPartnerInquiry = async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = createPartnerInquirySchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid inquiry');

  const inquiry = await prisma.$transaction(async (tx) => {
    const created = await tx.partnerInquiry.create({
      data: {
        partner_id: req.userId!,
        kind: parsed.data.kind,
        message: parsed.data.message,
        intended_amount_usd: parsed.data.intended_amount_usd,
      },
      select: { id: true, kind: true, status: true, created_at: true },
    });
    await audit(req.userId!, 'partner.inquiry.create', { type: 'partner_inquiry', id: created.id }, { kind: created.kind }, tx);
    return created;
  });
  res.status(201).json({ inquiry });
};

export const listPartnerInquiries = async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = listPartnerInquiriesQuerySchema.safeParse(req.query);
  if (!parsed.success) throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid pagination options');
  const { status, limit, cursor } = parsed.data;
  const where = status ? { status } : {};

  if (cursor) {
    const cursorRow = await prisma.partnerInquiry.findFirst({ where: { id: cursor, ...where }, select: { id: true } });
    if (!cursorRow) throw new HttpError(400, 'INVALID_CURSOR', 'The cursor does not identify an inquiry in this result set');
  }

  const rows = await prisma.partnerInquiry.findMany({
    where,
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    select: {
      id: true,
      partner_id: true,
      email: true,
      name: true,
      source_topic: true,
      kind: true,
      message: true,
      intended_amount_usd: true,
      status: true,
      handled_by: true,
      created_at: true,
      updated_at: true,
      partner: { select: { id: true, username: true, email: true } },
      handler: { select: { id: true, username: true, email: true } },
    },
  });
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  await audit(req.userId!, 'partner.inquiry.list', { type: 'endpoint', id: '/admin/partner-inquiries' });

  res.json({
    items,
    next_cursor: hasMore ? items[items.length - 1]!.id : null,
  });
};

export const updatePartnerInquiry = async (req: AuthRequest, res: Response): Promise<void> => {
  const { id } = req.params as { id: string };
  const parsed = updatePartnerInquirySchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid inquiry status');

  const inquiry = await prisma.$transaction(async (tx) => {
    const current = await tx.partnerInquiry.findUnique({ where: { id }, select: { status: true } });
    if (!current) throw new HttpError(404, 'NOT_FOUND', 'Partner inquiry not found');

    const updated = await tx.partnerInquiry.update({
      where: { id },
      data: {
        status: parsed.data.status,
        handled_by: parsed.data.status === 'new' ? null : req.userId!,
      },
      select: { id: true, status: true, handled_by: true, updated_at: true },
    });
    await audit(
      req.userId!,
      'partner.inquiry.update',
      { type: 'partner_inquiry', id },
      { from: current.status, to: updated.status },
      tx
    );
    return updated;
  });
  res.json({ inquiry });
};
