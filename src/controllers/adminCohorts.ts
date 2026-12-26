import type { Request, Response } from 'express';
import { prisma } from '../db.js';
import { HttpError } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { INVITE_DAYS, newInvitation, newTestKey, windowState } from '../lib/admissions.js';
import { purgeTestWindow } from '../jobs/retention.js';
import { sendAcceptance } from '../lib/admissionsEmail.js';
import { publishDecision } from '../lib/publishDecision.js';
import type { AuthRequest } from '../middleware/auth.js';
import { toDbDate } from '../lib/age.js';
import { needsGuardian } from '../lib/guardian.js';

type Dates = { opens_at: Date; closes_at: Date; decisions_publish_at: Date };

const checkDates = async (d: Dates, ignoreId?: string, isTest = false) => {
  if (!(d.opens_at < d.closes_at)) throw new HttpError(400, 'VALIDATION_ERROR', 'The window must close after it opens');
  if (!isTest && !(d.closes_at <= d.decisions_publish_at)) throw new HttpError(400, 'VALIDATION_ERROR', 'Decisions cannot be released before the window closes');
  if (isTest) return;
  const clash = await prisma.applicationWindow.findFirst({
    // Test windows are rehearsals and never block or are blocked by a real one.
    where: { id: { not: ignoreId }, is_test: false, archived_at: null, opens_at: { lt: d.closes_at }, closes_at: { gt: d.opens_at } },
  });
  if (clash) throw new HttpError(409, 'WINDOW_OVERLAP', 'Another window already covers part of these dates');
};

const shape = (w: { id: string; opens_at: Date; closes_at: Date; decisions_publish_at: Date; target_size: number | null; status: string; note: string | null; is_test?: boolean; test_key?: string | null; archived_at?: Date | null }, counts?: Record<string, number>) => ({
  id: w.id,
  opens_at: w.opens_at.toISOString(),
  closes_at: w.closes_at.toISOString(),
  decisions_publish_at: w.decisions_publish_at.toISOString(),
  target_size: w.target_size,
  note: w.note,
  state: windowState(w),
  released: w.status === 'published',
  archived_at: w.archived_at?.toISOString() ?? null,
  is_test: w.is_test ?? false,
  // The private link's key. Only admins reach this endpoint.
  test_key: w.is_test ? w.test_key ?? null : null,
  ...(counts && { applications: counts }),
});

export const listCohorts = async (_req: Request, res: Response): Promise<void> => {
  const windows = await prisma.applicationWindow.findMany({ where: { archived_at: null }, orderBy: { opens_at: 'desc' } });
  const grouped = await prisma.application.groupBy({ by: ['window_id', 'status'], _count: { _all: true } });
  const items = windows.map((w) => {
    const counts: Record<string, number> = {};
    for (const g of grouped) if (g.window_id === w.id) counts[g.status] = g._count._all;
    return shape(w, counts);
  });
  res.json({ items });
};

export const createCohort = async (req: AuthRequest, res: Response): Promise<void> => {
  const b = req.body as Dates & { target_size?: number | null; note?: string | null };
  await checkDates(b);
  const w = await prisma.applicationWindow.create({
    data: { opens_at: b.opens_at, closes_at: b.closes_at, decisions_publish_at: b.decisions_publish_at, target_size: b.target_size ?? null, note: b.note ?? null, form_version: 'v1', created_by: req.userId },
  });
  await audit(req.userId!, 'cohort.create', { type: 'application_window', id: w.id });
  res.status(201).json(shape(w));
};

/**
 * A rehearsal window, open right now, reachable only through its private link. Decisions are releasable at once
 * (its decision date is its opening time) so the whole path can be walked in one sitting.
 */
export const createTestCohort = async (req: AuthRequest, res: Response): Promise<void> => {
  const b = req.body as { days: number; note?: string | null };
  const now = new Date();
  const w = await prisma.applicationWindow.create({
    data: {
      opens_at: now, closes_at: new Date(now.getTime() + b.days * 86_400_000), decisions_publish_at: now,
      note: b.note ?? 'Test window', form_version: 'v1', created_by: req.userId, is_test: true, test_key: newTestKey(),
    },
  });
  await audit(req.userId!, 'cohort.create_test', { type: 'application_window', id: w.id });
  res.status(201).json(shape(w));
};

/** Deletes a test window and everything in it. Real windows can never be deleted here. */
export const purgeCohort = async (req: AuthRequest, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const w = await prisma.applicationWindow.findUnique({ where: { id }, select: { is_test: true } });
  if (!w) throw new HttpError(404, 'NOT_FOUND', 'Window not found');
  if (!w.is_test) throw new HttpError(409, 'NOT_TEST', 'Only test windows can be deleted. Real windows are kept as the record.');
  const removed = await purgeTestWindow(id, `test window purged by admin ${req.userId}`);
  res.json({ purged: removed });
};

export const updateCohort = async (req: AuthRequest, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const current = await prisma.applicationWindow.findUnique({ where: { id } });
  if (!current) throw new HttpError(404, 'NOT_FOUND', 'Window not found');
  if (current.archived_at) throw new HttpError(409, 'WINDOW_ARCHIVED', 'This window is archived');
  const b = req.body as Partial<Dates> & { target_size?: number | null; note?: string | null };
  const next = { opens_at: b.opens_at ?? current.opens_at, closes_at: b.closes_at ?? current.closes_at, decisions_publish_at: b.decisions_publish_at ?? current.decisions_publish_at };
  await checkDates(next, id, current.is_test);
  const w = await prisma.applicationWindow.update({
    where: { id },
    data: { ...next, ...(b.target_size !== undefined && { target_size: b.target_size }), ...(b.note !== undefined && { note: b.note }) },
  });
  await audit(req.userId!, 'cohort.update', { type: 'application_window', id }, { before: shape(current), after: shape(w) });
  res.json(shape(w));
};

/** Remove a real window from new applications without deleting applicant records or invitations. */
export const archiveCohort = async (req: AuthRequest, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const w = await prisma.applicationWindow.findUnique({ where: { id }, select: { id: true, is_test: true, archived_at: true } });
  if (!w) throw new HttpError(404, 'NOT_FOUND', 'Window not found');
  if (w.is_test) throw new HttpError(409, 'TEST_WINDOW', 'Use Delete test window for rehearsals');
  if (w.archived_at) throw new HttpError(409, 'WINDOW_ARCHIVED', 'This window is already archived');
  const archived = await prisma.$transaction(async (tx) => {
    const changed = await tx.applicationWindow.updateMany({ where: { id, archived_at: null }, data: { archived_at: new Date() } });
    if (!changed.count) throw new HttpError(409, 'WINDOW_ARCHIVED', 'This window is already archived');
    await audit(req.userId!, 'cohort.archive', { type: 'application_window', id }, {}, tx);
    return tx.application.count({ where: { window_id: id } });
  });
  res.json({ archived: true, retained_applications: archived });
};

/** An admin can invite an innovator directly, without making an application or a fake window. */
export const inviteMember = async (req: AuthRequest, res: Response): Promise<void> => {
  const { email, birth_date } = req.body as { email: string; birth_date: string };
  if (needsGuardian(toDbDate(birth_date))) throw new HttpError(409, 'GUARDIAN_REQUIRED', 'Direct invites currently require the person to be 16 or older. Younger innovators need guardian confirmation through an application.');
  const existing = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, email_verified: true }, select: { id: true } });
  if (existing) throw new HttpError(409, 'ACCOUNT_EXISTS', 'This person already has an account');
  const pending = await prisma.invitation.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, role: 'member', used_at: null, revoked_at: null, expires_at: { gt: new Date() } }, select: { id: true } });
  if (pending) throw new HttpError(409, 'INVITE_EXISTS', 'An active invitation already exists for this address');
  const invite = newInvitation();
  const row = await prisma.invitation.create({ data: { token_hash: invite.hash, email, birth_date: toDbDate(birth_date), role: 'member', source: 'admin', expires_at: invite.expires, created_by: req.userId } });
  try {
    await sendAcceptance(email, invite.token, INVITE_DAYS);
  } catch (err) {
    await prisma.invitation.update({ where: { id: row.id }, data: { revoked_at: new Date() } });
    throw new HttpError(502, 'EMAIL_FAILED', 'The invitation email failed; no usable invitation was left behind');
  }
  await audit(req.userId!, 'member.manual_invite', { type: 'invitation', id: row.id }, { email });
  res.status(201).json({ id: row.id, email, expires_at: row.expires_at.toISOString() });
};

/**
 * Publishes the window's decisions all at once, on or after the announced date. Accepted applicants get a
 * single-use, email-bound, expiring invitation; declined ones start the 6-month retention clock.
 * Running it twice is safe: anything already released is skipped.
 */
export const releaseCohort = async (req: AuthRequest, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const w = await prisma.applicationWindow.findUnique({ where: { id } });
  if (!w) throw new HttpError(404, 'NOT_FOUND', 'Window not found');
  if (w.archived_at) throw new HttpError(409, 'WINDOW_ARCHIVED', 'This window is archived');
  if (new Date() < w.decisions_publish_at) throw new HttpError(409, 'TOO_EARLY', 'Results are released on the announced decision date, not before');
  const { allow_undecided } = req.body as { allow_undecided?: boolean };

  const undecided = await prisma.application.count({ where: { window_id: id, status: { in: ['submitted', 'under_review', 'shortlisted'] } } });
  if (undecided > 0 && !allow_undecided) {
    throw new HttpError(409, 'UNDECIDED', `${undecided} application(s) have no decision yet. Decide them, or release anyway and they stay under review.`);
  }

  const apps = await prisma.application.findMany({ where: { window_id: id, status: { in: ['accepted', 'declined', 'waitlisted'] }, published_at: null } });
  let invited = 0;
  let released = 0;
  const failed: string[] = [];
  for (const a of apps) {
    try {
      if (await publishDecision(a, w, req.userId!)) {
        released++;
        if (a.status === 'accepted') invited++;
      }
    } catch (err) {
      console.error('Decision email failed:', err);
      failed.push(a.id);
    }
  }
  if (!failed.length) await prisma.applicationWindow.update({ where: { id }, data: { status: 'published' } });
  await audit(req.userId!, 'cohort.release', { type: 'application_window', id }, { released, invited, failed: failed.length, ...(w.is_test && { test: true }) });
  res.json({ released, invited, failed: failed.length, still_under_review: undecided });
};
