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

export const getPartnerImpact = async (req: AuthRequest, res: Response): Promise<void> => {
  const impact = partnerImpactResponseSchema.parse(await getPartnerMetrics());
  res.json(impact);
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
