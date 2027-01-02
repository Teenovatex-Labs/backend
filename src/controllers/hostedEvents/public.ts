import type { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import type { EventGuest, HostedEvent } from '@prisma/client';
import { prisma } from '../../db.js';
import { HttpError } from '../../lib/errors.js';
import { announceStatus, isOver, landingStatus, lockEvent, promoteWaitlist, statusMail } from '../../lib/hostedEvents/guests.js';
import { calendarFile, collectionCalendar } from '../../lib/hostedEvents/calendar.js';
import { eventPageUrl, makeToken, newGuestCode, readStop, readToken, ticketUrl } from '../../lib/hostedEvents/links.js';
import { queueMail } from '../../lib/hostedEvents/mail.js';
import type { AuthRequest } from '../../middleware/auth.js';
import { cleanAnswers } from '../../lib/hostedEvents/questions.js';
import { rememberPerson } from '../../lib/hostedEvents/people.js';

const publicShape = (e: HostedEvent, going: number, showPlace = false, workspace = false) => ({
  slug: e.slug, title: e.title, description: e.description, starts_at: e.starts_at, ends_at: e.ends_at, timezone: e.timezone,
  location: e.hide_location && !showPlace ? null : e.location,
  location_hidden: e.hide_location && !showPlace && !!e.location,
  cover_url: e.cover_url, status: e.status, audience: e.audience, kind: e.kind, going,
  ...(e.kind === 'challenge' && { challenge_brief: e.challenge_brief, challenge_images: e.challenge_images, challenge_rules: e.challenge_rules, judging_criteria: e.judging_criteria, prizes: e.prizes, submission_guide: e.submission_guide, submission_deadline: e.submission_deadline, submission_mode: e.submission_mode, launch_locked: e.launch_locked, require_repo: e.require_repo, require_demo: e.require_demo, allow_resubmission: e.allow_resubmission, max_team_size: e.max_team_size, submission_link: workspace && e.submission_mode === 'external' && e.submission_deadline && e.submission_deadline > new Date() && (!e.launch_locked || e.starts_at <= new Date()) ? e.submission_link : null }),
  spots_left: e.capacity === null ? null : Math.max(0, e.capacity - going),
  is_over: isOver(e), registration_open: e.registration_open && e.status === 'published' && !isOver(e),
  approval_required: e.approval_required, waitlist_all: e.waitlist_all, waitlist_enabled: e.waitlist_enabled,
});
/** "Ada O." First name and an initial, and only for guests who agreed to it. */
const publicName = (full: string) => { const [first = '', ...rest] = full.trim().split(/\s+/); const last = rest.at(-1); return last ? `${first} ${last[0]!.toUpperCase()}.` : first; };

const crowd = async (e: HostedEvent) => {
  if (!e.show_guests) return { going: null, attended: null, faces: [] as string[] };
  const [count, attended, named] = await Promise.all([
    going(e.id),
    prisma.eventGuest.count({ where: { event_id: e.id, checked_in_at: { not: null } } }),
    prisma.eventGuest.findMany({ where: { event_id: e.id, status: 'approved', show_name: true }, orderBy: { created_at: 'asc' }, take: 5, select: { full_name: true } }),
  ]);
  return { going: count, attended, faces: named.map((g) => publicName(g.full_name)) };
};
const going = (event_id: string) => prisma.eventGuest.count({ where: { event_id, status: 'approved' } });

export const listPublic = async (_req: Request, res: Response): Promise<void> => {
  const events = await prisma.hostedEvent.findMany({ where: { status: 'published', listed: true }, orderBy: { starts_at: 'desc' }, take: 40, include: { _count: { select: { guests: { where: { status: 'approved' } } } } } });
  const all = await Promise.all(events.map(async (e) => ({ ...publicShape(e, e._count.guests), ...(await crowd(e)) })));
  res.json({ upcoming: all.filter((e) => !e.is_over).reverse(), past: all.filter((e) => e.is_over) });
};

const bySlug = async (slug: string) => {
  const e = await prisma.hostedEvent.findUnique({ where: { slug } });
  if (!e || e.status === 'draft') throw new HttpError(404, 'NOT_FOUND', 'Event not found');
  return e;
};

export const showPublic = async (req: Request, res: Response): Promise<void> => {
  const e = await bySlug(String(req.params.slug));
  const hosts = await prisma.eventOrganizer.findMany({ where: { event_id: e.id, listed: true }, orderBy: { created_at: 'asc' }, select: { user: { select: { full_name: true, avatar_url: true } } } });
  res.json({ ...publicShape(e, await going(e.id)), ...(await crowd(e)), questions: e.questions, hosts: hosts.map((h) => ({ name: h.user.full_name, avatar_url: h.user.avatar_url })) });
};

type RegisterBody = { full_name: string; email: string; is_minor: boolean; guardian_name?: string; guardian_email?: string; answers: Record<string, string>; show_name: boolean; website?: string };

/**
 * Anyone may register without an account. The answer is the same whether or not the address is already on the
 * list, so this cannot be used to find out who is coming; the ticket itself only ever travels by email.
 */
export const register = async (req: AuthRequest, res: Response): Promise<void> => {
  const b = req.body as RegisterBody;
  const e = await bySlug(String(req.params.slug));
  if (!e.registration_open || e.status !== 'published') throw new HttpError(409, 'REGISTRATION_CLOSED', 'Registration is closed.');
  if (isOver(e)) throw new HttpError(409, 'EVENT_OVER', 'This event has already happened.');
  const answers = cleanAnswers(e.questions, b.answers);
  if (b.website) { res.status(202).json({ status: 'pending' }); return; }
  if (e.audience === 'teenovators') {
    const member = await prisma.user.findFirst({ where: { email: { equals: b.email, mode: 'insensitive' }, email_verified: true, membership_status: { in: ['active', 'onboarding'] } }, select: { id: true } });
    if (!member) throw new HttpError(403, 'TEENOVATORS_ONLY', 'This event is for active Teenovators. Use the email on your TeenovateX account.');
  }

  const result = await prisma.$transaction(async (tx) => {
    await lockEvent(tx, e.id);
    const status = await landingStatus(tx, e);
    const existing = await tx.eventGuest.findUnique({ where: { event_id_email: { event_id: e.id, email: b.email } } });
    // A place someone gave up can be asked for again; a refusal by the organizers stands.
    if (existing && existing.status !== 'cancelled') return { status: existing.status, existing };
    if (!status) return { status, existing: null };
    const data = { full_name: b.full_name, is_minor: b.is_minor, guardian_name: b.is_minor ? b.guardian_name! : null, guardian_email: b.is_minor ? b.guardian_email! : null, answers, show_name: b.show_name, status, ...(req.userId && { user_id: req.userId }) };
    const guest = existing
      ? await tx.eventGuest.update({ where: { id: existing.id }, data })
      : await tx.eventGuest.create({ data: { ...data, event_id: e.id, email: b.email, code: newGuestCode() } });
    await rememberPerson(guest, tx);
    return { status, guest };
  });

  if (!result.status) throw new HttpError(409, 'EVENT_FULL', 'This event is full.');
  if ('guest' in result && result.guest) await announceStatus(e, [result.guest]);
  // At most one repeat an hour, so the form can't be used to flood somebody's inbox.
  else if (result.existing) await queueMail([statusMail(e, result.existing, `again:${Math.floor(Date.now() / 3_600_000)}`)]);
  res.status(202).json({ status: result.status });
};

const byTicket = async (token: string) => {
  const g = await prisma.eventGuest.findUnique({ where: { id: readToken('ticket', token) }, include: { event: true, submission: true, signatures: { include: { document: { select: { title: true, required: true } } } } } });
  if (!g || g.event.status === 'draft') throw new HttpError(404, 'NOT_FOUND', 'This link is not valid.');
  return g;
};

const eligibleForChallenge = async (g: Awaited<ReturnType<typeof byTicket>>) =>
  g.event.audience !== 'teenovators' || !!(await prisma.user.findFirst({ where: { email: { equals: g.email, mode: 'insensitive' }, email_verified: true, membership_status: { in: ['active', 'onboarding'] } }, select: { id: true } }));

export const showTicket = async (req: Request, res: Response): Promise<void> => {
  const g = await byTicket(String(req.params.token));
  const approved = g.status === 'approved';
  const workspace = approved && g.event.kind === 'challenge' && g.event.status === 'published' && await eligibleForChallenge(g);
  res.json({
    event: publicShape(g.event, await going(g.event_id), approved, workspace),
    // Someone who was invited answers the same questions as everyone else, when they accept.
    questions: g.status === 'invited' ? g.event.questions : [],
    guest: { full_name: g.full_name, status: g.status, code: approved ? g.code : null, checked_in_at: g.checked_in_at, feedback_rating: g.feedback_rating },
    challenge: workspace ? { launch_code: g.launched_at ? g.launch_code : null, launched_at: g.launched_at, launch_prompt: g.launched_at ? g.event.launch_prompt : null, submission: g.submission } : null,
    documents: approved
      ? g.signatures.filter((s) => s.status !== 'voided').map((s) => ({ title: s.document.title, required: s.document.required, status: s.status, by_guardian: s.signer_email !== g.email, signer_name: s.signer_name, sign_token: s.signer_email === g.email ? makeToken('sign', s.id) : null }))
      : [],
  });
};

const challengeGuest = async (token: string) => {
  const g = await byTicket(token);
  if (g.event.kind !== 'challenge' || g.event.status !== 'published') throw new HttpError(404, 'NOT_FOUND', 'Challenge not found.');
  if (g.status !== 'approved') throw new HttpError(403, 'NOT_APPROVED', 'You need an approved place to start or submit.');
  if (g.event.launch_locked && g.event.starts_at > new Date()) throw new HttpError(409, 'NOT_STARTED', 'The challenge opens at its launch time.');
  if (!g.event.submission_deadline || g.event.submission_deadline <= new Date()) throw new HttpError(409, 'DEADLINE_PASSED', 'The submission deadline has passed.');
  if (!(await eligibleForChallenge(g))) throw new HttpError(403, 'TEENOVATORS_ONLY', 'Use an active Teenovator email.');
  return g;
};

export const startChallenge = async (req: Request, res: Response): Promise<void> => {
  const g = await challengeGuest(String(req.params.token));
  await prisma.eventGuest.updateMany({ where: { id: g.id, launched_at: null, status: 'approved' }, data: { launch_code: randomBytes(12).toString('hex'), launched_at: new Date() } });
  const started = await prisma.eventGuest.findUniqueOrThrow({ where: { id: g.id } });
  res.json({ launch_code: started.launch_code, launched_at: started.launched_at });
};

export const saveSubmission = async (req: Request, res: Response): Promise<void> => {
  const g = await challengeGuest(String(req.params.token));
  if (g.event.submission_mode !== 'internal') throw new HttpError(409, 'EXTERNAL_SUBMISSION', 'Follow the submission link on your challenge page.');
  const { launch_code, ...b } = req.body as { launch_code?: string; title: string; description: string; project_url: string; repo_url?: string; demo_url?: string; proof: string; teammates: string[] };
  if (g.event.launch_locked && (!g.launched_at || !g.launch_code || launch_code !== g.launch_code)) throw new HttpError(403, 'LAUNCH_CODE_REQUIRED', 'Start the challenge and enter your launch code.');
  if (g.event.require_repo && !b.repo_url) throw new HttpError(400, 'REPO_REQUIRED', 'Add a repository link.');
  if (g.event.require_demo && !b.demo_url) throw new HttpError(400, 'DEMO_REQUIRED', 'Add a demo link.');
  if (b.teammates.length + 1 > g.event.max_team_size || new Set([g.email, ...b.teammates]).size !== b.teammates.length + 1) throw new HttpError(400, 'TEAM_INVALID', 'Check team size and remove duplicate emails.');
  if (b.teammates.length) {
    const registered = await prisma.eventGuest.findMany({ where: { event_id: g.event_id, email: { in: b.teammates }, status: 'approved' }, select: { email: true } });
    const approved = new Set(registered.map((person) => person.email.toLowerCase()));
    if (b.teammates.some((email) => !approved.has(email))) throw new HttpError(403, 'TEAM_NOT_APPROVED', 'Every teammate must register and be approved before joining an entry. Places and waitlists apply to everyone.');
  }
  if (g.event.audience === 'teenovators' && b.teammates.length) {
    const members = await prisma.user.findMany({ where: { email: { in: b.teammates, mode: 'insensitive' }, email_verified: true, membership_status: { in: ['active', 'onboarding'] } }, select: { email: true } });
    const verified = new Set(members.map((m) => m.email.toLowerCase()));
    if (b.teammates.some((email) => !verified.has(email))) throw new HttpError(403, 'TEAM_NOT_ELIGIBLE', 'Every teammate needs an active Teenovator account.');
  }
  const submission = await prisma.$transaction(async (tx) => {
    await lockEvent(tx, g.event_id);
    const now = new Date();
    const current = await tx.eventGuest.findUniqueOrThrow({ where: { id: g.id }, include: { event: true } });
    if (current.status !== 'approved' || current.event.status !== 'published' || current.event.submission_deadline! <= now || (current.event.launch_locked && current.event.starts_at > now)) throw new HttpError(409, 'SUBMISSION_CLOSED', 'Submissions are closed.');
    if (!current.event.allow_resubmission && (await tx.challengeSubmission.findUnique({ where: { guest_id: g.id }, select: { id: true } }))) throw new HttpError(409, 'ALREADY_SUBMITTED', 'This challenge allows one final submission.');
    return tx.challengeSubmission.upsert({ where: { guest_id: g.id }, create: { ...b, guest_id: g.id, event_id: g.event_id }, update: b });
  });
  res.json({ submission });
};

/** The QR code as a picture, so it can sit inside an email. Stops working if the place is given up. */
export const ticketQr = async (req: Request, res: Response): Promise<void> => {
  const g = await byTicket(String(req.params.token));
  if (g.status !== 'approved') throw new HttpError(404, 'NOT_FOUND', 'This ticket is not active.');
  // Mail apps show this from their own address, which the default header would block.
  res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=300', 'Cross-Origin-Resource-Policy': 'cross-origin' });
  res.send(await QRCode.toBuffer(g.code, { width: 600, margin: 2, errorCorrectionLevel: 'M' }));
};

const sendCalendar = (res: Response, e: HostedEvent, place: string | null, details: string) => {
  res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': `attachment; filename="${e.slug}.ics"`, 'Cache-Control': 'no-store' });
  res.send(calendarFile(e, place, details));
};
export const ticketCalendar = async (req: Request, res: Response): Promise<void> => {
  const g = await byTicket(String(req.params.token));
  sendCalendar(res, g.event, g.status === 'approved' || !g.event.hide_location ? g.event.location : null, `Your ticket: ${ticketUrl(g.id)}`);
};
export const publicCalendar = async (req: Request, res: Response): Promise<void> => {
  const e = await bySlug(String(req.params.slug));
  sendCalendar(res, e, e.hide_location ? null : e.location, eventPageUrl(e.slug));
};

/** Accept or turn down an invitation, or give up a place. */
export const replyTicket = async (req: Request, res: Response): Promise<void> => {
  const g = await byTicket(String(req.params.token));
  const { going: yes, answers: raw } = req.body as { going: boolean; answers: Record<string, string> };
  const e = g.event;
  if (isOver(e) || e.status !== 'published') throw new HttpError(409, 'EVENT_OVER', 'This event is no longer open.');
  const answers = yes && g.status === 'invited' ? cleanAnswers(e.questions, raw) : {};
  const { changed, promoted } = await prisma.$transaction(async (tx) => {
    await lockEvent(tx, e.id);
    const now = await tx.eventGuest.findUniqueOrThrow({ where: { id: g.id } });
    if (yes) {
      if (now.status !== 'invited') throw new HttpError(409, 'NOT_INVITED', 'This invitation has already been answered.');
      if (e.audience === 'teenovators') {
        const member = await tx.user.findFirst({ where: { email: { equals: now.email, mode: 'insensitive' }, email_verified: true, membership_status: { in: ['active', 'onboarding'] } }, select: { id: true } });
        if (!member) throw new HttpError(403, 'TEENOVATORS_ONLY', 'This event is for active Teenovators. Use the email on your TeenovateX account.');
      }
      // An invitation skips approval, but not a full room.
      const landing = await landingStatus(tx, { ...e, approval_required: false, waitlist_all: false });
      if (!landing) throw new HttpError(409, 'EVENT_FULL', 'This event is full.');
      return { changed: await tx.eventGuest.update({ where: { id: g.id }, data: { status: landing, answers } }), promoted: [] as EventGuest[] };
    }
    if (now.checked_in_at) throw new HttpError(409, 'ALREADY_IN', 'You are already checked in.');
    if (now.status === 'cancelled' || now.status === 'declined') return { changed: null, promoted: [] as EventGuest[] };
    await tx.slotBooking.deleteMany({where:{guest_id:g.id,slot:{starts_at:{gt:new Date()}}}});
    const out = await tx.eventGuest.update({ where: { id: g.id }, data: { status: 'cancelled' } });
    return { changed: out, promoted: await promoteWaitlist(tx, e) };
  });
  await announceStatus(e, [...(changed ? [changed] : []), ...promoted]);
  res.json({ status: changed?.status ?? g.status });
};

export const leaveFeedback = async (req: Request, res: Response): Promise<void> => {
  const g = await byTicket(String(req.params.token));
  if (g.status !== 'approved' || g.event.starts_at > new Date()) throw new HttpError(409, 'TOO_EARLY', 'You can leave feedback once the event has started.');
  const b = req.body as { rating: number; text?: string };
  await prisma.eventGuest.update({ where: { id: g.id }, data: { feedback_rating: b.rating, feedback_text: b.text ?? null } });
  res.json({ ok: true });
};


/** "Don't email me about future events", from the link in those emails. */
export const stopEmails = async (req: Request, res: Response): Promise<void> => {
  const email = readStop(String(req.params.token));
  await prisma.eventOptOut.upsert({ where: { email }, create: { email }, update: {} });
  res.json({ ok: true });
};

export async function publicSchedule(req:Request,res:Response) {
  const kind=req.query.kind;
  const items=await prisma.hostedEvent.findMany({
    where:{listed:true,status:'published',audience:'global',...(kind==='event'||kind==='challenge'?{kind}:{}),
      OR:[{starts_at:{gte:new Date()}},{ends_at:{gte:new Date()}}]},
    select:{id:true,slug:true,title:true,starts_at:true,ends_at:true,updated_at:true},
    orderBy:{starts_at:'asc'},take:250
  });
  res.type('text/calendar').set('Content-Disposition','inline; filename="teenovatex.ics"').send(collectionCalendar(items));
}
