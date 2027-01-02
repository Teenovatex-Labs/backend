import type { NextFunction, Response } from 'express';
import type { EventGuest, HostedEvent, Prisma } from '@prisma/client';
import { config } from '../../config.js';
import { prisma } from '../../db.js';
import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/errors.js';
import { announceStatus, firstName, isOver, lockEvent, promoteWaitlist, signRequestMail, signerOf, sendDocuments, statusMail } from '../../lib/hostedEvents/guests.js';
import { eventPageUrl, makeToken, manageUrl, newGuestCode, ticketUrl } from '../../lib/hostedEvents/links.js';
import { drainMail, eventWhen, queueMail, renderEventEmail } from '../../lib/hostedEvents/mail.js';
import { inspectPdf, sha256, type DocField } from '../../lib/hostedEvents/pdf.js';
import { can } from '../../lib/permissions.js';
import { assertNotOutranked } from '../../lib/rank.js';
import { slugify, uniqueSlug } from '../../lib/slug.js';
import { AUDIENCES } from '../../schemas/hostedEvents.js';
import type { AuthRequest } from '../../middleware/auth.js';
import { uploadToCloudinary } from '../../middleware/upload.js';
import { cleanImage } from '../../lib/attachments.js';
import { rememberPerson } from '../../lib/hostedEvents/people.js';
import { audienceOf, fillEmail, runCampaigns } from '../../jobs/eventMail.js';
import { sendPdf } from './signing.js';

export interface EventRequest extends AuthRequest {
  event?: HostedEvent;
  /** staff may do everything; a cohost everything but delete; checkin only the door. */
  access?: 'staff' | 'cohost' | 'checkin';
  file?: Express.Multer.File;
}
const target = (e: HostedEvent) => ({ type: 'hosted_event', id: e.id });

/** Loads :id and works out what this person may do with it. Always after requireAuth. */
export const eventAccess = (level: 'checkin' | 'cohost' | 'staff') => async (req: EventRequest, _res: Response, next: NextFunction): Promise<void> => {
  const id = String(req.params.id);
  const [event, user, organizer] = await Promise.all([
    prisma.hostedEvent.findUnique({ where: { id } }),
    prisma.user.findUnique({ where: { id: req.userId }, select: { role: true, suspended_until: true } }),
    prisma.eventOrganizer.findUnique({ where: { event_id_user_id: { event_id: id, user_id: req.userId! } } }),
  ]);
  const suspended = !!user?.suspended_until && user.suspended_until > new Date();
  const access = !user || suspended ? undefined : can(user.role, 'events.manage') ? 'staff' : organizer?.role;
  // People with no part in an event are not told whether it exists.
  if (!event || !access) throw new HttpError(404, 'NOT_FOUND', 'Event not found');
  const rank = { checkin: 0, cohost: 1, staff: 2 };
  if (rank[access] < rank[level]) throw new HttpError(403, 'FORBIDDEN', 'You do not have access to this');
  req.event = event;
  req.access = access;
  next();
};

// --- events ---------------------------------------------------------------------------------

export const listManaged = async (req: AuthRequest, res: Response): Promise<void> => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.userId }, select: { role: true } });
  const staff = can(user.role, 'events.manage');
  const events = await prisma.hostedEvent.findMany({
    where: staff ? {} : { organizers: { some: { user_id: req.userId } } },
    orderBy: { starts_at: 'desc' }, take: 100,
    select: { id: true, slug: true, title: true, kind: true, starts_at: true, ends_at: true, submission_deadline: true, timezone: true, status: true, capacity: true, _count: { select: { guests: { where: { status: 'approved' } } } } },
  });
  res.json({ can_create: staff, events: events.map(({ _count, ...e }) => ({ ...e, going: _count.guests, is_over: isOver(e) })) });
};

type EventBody = Partial<Omit<HostedEvent, 'starts_at' | 'ends_at' | 'submission_deadline'>> & { starts_at?: string; ends_at?: string | null; submission_deadline?: string | null };
const dates = (b: EventBody) => ({ ...(b.starts_at !== undefined && { starts_at: new Date(b.starts_at) }), ...(b.ends_at !== undefined && { ends_at: b.ends_at ? new Date(b.ends_at) : null }), ...(b.submission_deadline !== undefined && { submission_deadline: b.submission_deadline ? new Date(b.submission_deadline) : null }) });
const checkOrder = (starts: Date, ends: Date | null) => { if (ends && ends <= starts) throw new HttpError(400, 'VALIDATION_ERROR', 'It has to end after it starts'); };
const RESERVED = ['manage', 'ticket', 'sign', 'stop'];
const newSlug = (title: string) => uniqueSlug(slugify(title) || 'event', async (slug) => RESERVED.includes(slug) || !!(await prisma.hostedEvent.findUnique({ where: { slug }, select: { id: true } })));

export const createHosted = async (req: AuthRequest, res: Response): Promise<void> => {
  const b = req.body as EventBody & { title: string; description: string; starts_at: string };
  const d = dates(b);
  checkOrder(d.starts_at!, d.ends_at ?? null);
  const event = await prisma.hostedEvent.create({ data: { title: b.title, description: b.description, kind: b.kind ?? 'event', ...(b.kind === 'challenge' && { feedback_email: false }), location: b.location ?? null, capacity: b.capacity ?? null, audience: b.audience ?? 'global', ...(b.timezone && { timezone: b.timezone }), starts_at: d.starts_at!, ends_at: d.ends_at ?? null, slug: await newSlug(b.title), created_by: req.userId } });
  await audit(req.userId!, 'hosted_event.create', target(event), { title: event.title });
  res.status(201).json(event);
};

const outstanding = { status: { in: ['sent', 'viewed', 'declined'] as ('sent' | 'viewed' | 'declined')[] }, document: { required: true } };

export const showManaged = async (req: EventRequest, res: Response): Promise<void> => {
  const e = req.event!;
  const [groups, checkedIn, unsigned, requiredDocs, feedback] = await Promise.all([
    prisma.eventGuest.groupBy({ by: ['status'], where: { event_id: e.id }, _count: true }),
    prisma.eventGuest.count({ where: { event_id: e.id, checked_in_at: { not: null } } }),
    prisma.eventGuest.count({ where: { event_id: e.id, status: 'approved', signatures: { some: outstanding } } }),
    prisma.eventDocument.count({ where: { event_id: e.id, required: true, sent_at: { not: null } } }),
    prisma.eventGuest.aggregate({ where: { event_id: e.id, feedback_rating: { not: null } }, _avg: { feedback_rating: true }, _count: true }),
  ]);
  const count = Object.fromEntries(groups.map((g) => [g.status, g._count]));
  res.json({ event: { ...e, is_over: isOver(e) }, access: req.access, counts: { approved: 0, pending: 0, waitlisted: 0, invited: 0, declined: 0, cancelled: 0, ...count, checked_in: checkedIn, unsigned }, required_documents: requiredDocs, feedback: { average: feedback._avg.feedback_rating, count: feedback._count } });
};

export const listSubmissions = async (req: EventRequest, res: Response): Promise<void> => {
  const rows = await prisma.challengeSubmission.findMany({ where: { event_id: req.event!.id }, orderBy: { updated_at: 'desc' }, include: { guest: { select: { full_name: true, email: true, status: true, launched_at: true } } } });
  const members = await memberEmails(rows.flatMap((r) => [r.guest.email, ...((r.teammates as string[]) ?? [])]));
  res.json({ submissions: rows.map((r) => ({ ...r, is_teenovator: members.has(r.guest.email.toLowerCase()), team_members: ((r.teammates as string[]) ?? []).map((email) => ({ email, is_teenovator: members.has(email.toLowerCase()) })) })) });
};

export const updateHosted = async (req: EventRequest, res: Response): Promise<void> => {
  const e = req.event!;
  const { notify, confirm_live_conversion, ...b } = req.body as EventBody & { questions?: Prisma.InputJsonValue; notify?: boolean; confirm_live_conversion?: boolean };
  const d = dates(b);
  const status = b.status ?? e.status;
  const kind = b.kind ?? e.kind;
  const deadline = d.submission_deadline === undefined ? e.submission_deadline : d.submission_deadline;
  // Explicit null clears a value. Only absent fields inherit the previous value.
  const next = { ...e, ...b };
  if (kind === 'challenge' && status === 'published' && (
    !deadline || !next.challenge_brief?.trim()
    || (next.launch_locked && (deadline <= (d.starts_at ?? e.starts_at) || !next.launch_prompt?.trim()))
    || (next.submission_mode === 'external' && !next.submission_link)
  )) throw new HttpError(400, 'CHALLENGE_INCOMPLETE', 'Add a brief and deadline. Launch-locked challenges need a prompt and deadline after launch. External submissions need a secure link.');
  if (e.kind === 'challenge' && b.kind === 'event' && (await prisma.challengeSubmission.count({ where: { event_id: e.id } }))) throw new HttpError(409, 'HAS_SUBMISSIONS', 'This challenge already has submissions. Keep it as a challenge.');
  const converting = e.kind === 'event' && kind === 'challenge';
  const checkConversion = (now: number) => {
    if (!converting || e.starts_at.getTime() > now) return;
    if (!confirm_live_conversion || req.access !== 'staff') throw new HttpError(409, 'ALREADY_STARTED', 'Staff must confirm a live conversion in Details.');
    if (e.status !== 'published' || status !== 'published' || isOver(e, now) || !deadline || deadline.getTime() <= now
      || (d.starts_at && d.starts_at.getTime() !== e.starts_at.getTime()) || (b.slug && b.slug !== e.slug)) {
      throw new HttpError(409, 'INVALID_CONVERSION', 'Keep the original launch and link. Only ongoing published events with a future deadline can convert.');
    }
  };
  checkConversion(Date.now());
  if (status === 'published' && (b.cover_url === null || !e.cover_url)) throw new HttpError(400, 'COVER_REQUIRED', 'Add a cover image. Every published event needs one.');
  if (status === 'draft' && e.status === 'published' && (await prisma.eventGuest.count({ where: { event_id: e.id } }))) throw new HttpError(409, 'HAS_GUESTS', 'People have already registered. Cancel the event instead, so they are told.');
  if (b.slug && b.slug !== e.slug && (RESERVED.includes(b.slug) || (await prisma.hostedEvent.findUnique({ where: { slug: b.slug }, select: { id: true } })))) throw new HttpError(409, 'LINK_TAKEN', 'That link is already in use. Try another.');
  checkOrder(d.starts_at ?? e.starts_at, d.ends_at === undefined ? e.ends_at : d.ends_at);
  const { event, promoted } = await prisma.$transaction(async (tx) => {
    await lockEvent(tx, e.id);
    if (converting) {
      const current = await tx.hostedEvent.findUniqueOrThrow({ where: { id: e.id } });
      checkConversion(Date.now());
      if (current.updated_at.getTime() !== e.updated_at.getTime() || current.kind !== 'event') {
        throw new HttpError(409, 'STALE_CONVERSION', 'Reload the event and review the conversion again.');
      }
    }
    if (b.audience === 'teenovators' && e.audience !== 'teenovators') {
      const guests = await tx.eventGuest.findMany({ where: { event_id: e.id, status: { in: ['approved', 'pending', 'waitlisted', 'invited'] } }, select: { email: true } });
      const members = await memberEmails(guests.map((g) => g.email), tx);
      if (guests.some((g) => !members.has(g.email.toLowerCase()))) throw new HttpError(409, 'OUTSIDE_GUESTS', 'Some current guests are not Teenovators. Resolve those registrations before restricting this event.');
    }
    const event = await tx.hostedEvent.update({ where: { id: e.id }, data: { ...(b as object), ...d } });
    // Changing the default from waitlist-first only affects future registrations.
    // A larger room or removal of manual review can release the ordinary capacity waitlist.
    const moreRoom = e.capacity !== null && (event.capacity === null || event.capacity > e.capacity);
    const reviewEnded = e.approval_required && !event.approval_required;
    return { event, promoted: !e.waitlist_all && (moreRoom || reviewEnded) ? await promoteWaitlist(tx, event) : [] };
  });
  await announceStatus(event, promoted);
  if (event.status === 'cancelled' && e.status === 'published') {
    await prisma.eventCampaign.updateMany({ where: { event_id: e.id, status: 'scheduled' }, data: { status: 'cancelled' } });
    const guests = await prisma.eventGuest.findMany({ where: { event_id: e.id, status: { in: ['approved', 'pending', 'waitlisted', 'invited'] } }, select: { id: true, email: true, guardian_email: true } });
    const html = renderEventEmail({ heading: `${e.title} is cancelled.`, body: `This event was planned for ${eventWhen(e)}. It will not go ahead, and there is nothing you need to do. We're sorry.` });
    await queueMail([...new Set(guests.flatMap((g) => [g.email, g.guardian_email]).filter((x): x is string => !!x))].map((to) => ({ event_id: e.id, to, subject: `Cancelled: ${e.title}`, html, dedupe_key: `event-cancelled:${e.id}:${event.updated_at.getTime()}:${to}` })));
  }
  const moved = event.starts_at.getTime() !== e.starts_at.getTime();
  const relocated = event.location !== e.location;
  if (notify && event.status === 'published' && !isOver(event) && (moved || relocated)) {
    const guests = await prisma.eventGuest.findMany({ where: { event_id: e.id, status: 'approved' }, select: { id: true, email: true, full_name: true } });
    const lines = [moved && `New time: ${eventWhen(event)}`, relocated && `New place: ${event.location ?? 'to be announced'}`].filter(Boolean).join('\n');
    await queueMail(guests.map((g) => ({ event_id: e.id, to: g.email, subject: `Updated: ${e.title}`, dedupe_key: `changed:${g.id}:${event.updated_at.getTime()}`, html: renderEventEmail({ heading: 'The plan has changed.', body: `Hi ${firstName(g.full_name)},\n\n${event.title} has been updated.\n\n${lines}\n\nYour ticket still works. If you can no longer make it, you can give up your place from your ticket.`, cta: { label: 'Open your ticket', href: ticketUrl(g.id) } }) })));
  }
  await audit(req.userId!, 'hosted_event.update', target(e), { fields: Object.keys(b), ...(converting && { previous_kind: e.kind, kind, live_confirmation: !!confirm_live_conversion }), ...(b.status && { status: b.status }) });
  res.json(event);
};

export const uploadCover = async (req: EventRequest, res: Response): Promise<void> => {
  if (!req.file) throw new HttpError(400, 'NO_FILE', 'Choose an image.');
  const clean = await cleanImage(req.file.buffer);
  // Without image storage on a developer's machine, the picture itself is kept in the row.
  const cover_url = !config.isProduction && !config.cloudinary.cloudName ? `data:image/webp;base64,${clean.data.toString('base64')}` : await uploadToCloudinary(clean.data, 'events');
  await prisma.hostedEvent.update({ where: { id: req.event!.id }, data: { cover_url } });
  res.json({ cover_url });
};

export const uploadChallengeImage = async (req: EventRequest, res: Response): Promise<void> => {
  if (req.event!.kind !== 'challenge') throw new HttpError(409, 'NOT_CHALLENGE', 'This is not a challenge.');
  if (!req.file) throw new HttpError(400, 'NO_FILE', 'Choose an image.');
  const clean = await cleanImage(req.file.buffer);
  const url = !config.isProduction && !config.cloudinary.cloudName ? `data:image/webp;base64,${clean.data.toString('base64')}` : await uploadToCloudinary(clean.data, 'events');
  const images = await prisma.$transaction(async (tx) => {
    await lockEvent(tx, req.event!.id);
    const row = await tx.hostedEvent.findUniqueOrThrow({ where: { id: req.event!.id } });
    const current = row.challenge_images as string[];
    if (current.length >= 8) throw new HttpError(409, 'IMAGE_LIMIT', 'A challenge can have up to eight extra pictures.');
    const next = [...current, url];
    await tx.hostedEvent.update({ where: { id: row.id }, data: { challenge_images: next } });
    return next;
  });
  res.json({ images });
};

export const removeChallengeImage = async (req: EventRequest, res: Response): Promise<void> => {
  const index = Number(req.params.index);
  const images = await prisma.$transaction(async (tx) => {
    await lockEvent(tx, req.event!.id);
    const row = await tx.hostedEvent.findUniqueOrThrow({ where: { id: req.event!.id } });
    const current = row.challenge_images as string[];
    if (!Number.isInteger(index) || index < 0 || index >= current.length) throw new HttpError(404, 'NOT_FOUND', 'Picture not found.');
    const next = current.filter((_, i) => i !== index);
    await tx.hostedEvent.update({ where: { id: row.id }, data: { challenge_images: next } });
    return next;
  });
  res.json({ images });
};

export const duplicateHosted = async (req: EventRequest, res: Response): Promise<void> => {
  const e = req.event!;
  const { id: _id, slug: _slug, created_at: _c, updated_at: _u, ...rest } = e;
  const copy = await prisma.hostedEvent.create({ data: { ...rest, questions: rest.questions as Prisma.InputJsonValue, challenge_images: rest.challenge_images as Prisma.InputJsonValue, title: `${e.title} (copy)`.slice(0, 120), slug: await newSlug(e.title), status: 'draft', created_by: req.userId } });
  await audit(req.userId!, 'hosted_event.create', target(copy), { copied_from: e.id });
  res.status(201).json(copy);
};

export const deleteHosted = async (req: EventRequest, res: Response): Promise<void> => {
  const e = req.event!;
  await assertNotOutranked(req.userId!, e.created_by);
  await prisma.$transaction(async (tx) => {
    // The guest list goes with the event, so who turned up is counted onto the people themselves first.
    const came = await tx.eventGuest.findMany({ where: { event_id: e.id, checked_in_at: { not: null } }, select: { email: true } });
    await tx.eventPerson.updateMany({ where: { email: { in: came.map((g) => g.email) } }, data: { past_visits: { increment: 1 } } });
    await tx.hostedEvent.delete({ where: { id: e.id } });
  });
  await audit(req.userId!, 'hosted_event.delete', target(e), { title: e.title });
  res.json({ ok: true });
};

// --- team -----------------------------------------------------------------------------------

export const listTeam = async (req: EventRequest, res: Response): Promise<void> => {
  const team = await prisma.eventOrganizer.findMany({ where: { event_id: req.event!.id }, orderBy: { created_at: 'asc' }, include: { user: { select: { id: true, full_name: true, username: true, email: true, avatar_url: true } } } });
  res.json({ team: team.map((t) => ({ ...t.user, role: t.role, listed: t.listed })) });
};

export const addOrganizer = async (req: EventRequest, res: Response): Promise<void> => {
  const e = req.event!;
  const { email, role, listed } = req.body as { email: string; role: 'cohost' | 'checkin'; listed: boolean };
  const user = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, email_verified: true }, select: { id: true, full_name: true, email: true } });
  if (!user) throw new HttpError(404, 'NO_ACCOUNT', 'Nobody with a TeenovateX account uses that email. They need an account before they can help run the event.');
  await prisma.eventOrganizer.upsert({ where: { event_id_user_id: { event_id: e.id, user_id: user.id } }, create: { event_id: e.id, user_id: user.id, role, listed, added_by: req.userId }, update: { role, listed } });
  await audit(req.userId!, 'hosted_event.organizer_add', target(e), { user_id: user.id, role });
  await queueMail([{ event_id: e.id, to: user.email, subject: `You're helping run ${e.title}`, dedupe_key: `organizer:${e.id}:${user.id}:${role}`, html: renderEventEmail({ heading: "You're on the team.", body: `You can now ${role === 'cohost' ? 'manage' : 'check people in at'} ${e.title} (${eventWhen(e)}). Sign in with your TeenovateX account.`, cta: { label: 'Open the event', href: manageUrl(e.id) } }) }]);
  res.status(201).json({ ok: true });
};

export const removeOrganizer = async (req: EventRequest, res: Response): Promise<void> => {
  const user_id = String(req.params.userId);
  const { count } = await prisma.eventOrganizer.deleteMany({ where: { event_id: req.event!.id, user_id } });
  if (count) await audit(req.userId!, 'hosted_event.organizer_remove', target(req.event!), { user_id });
  res.json({ ok: true });
};

// --- guests ---------------------------------------------------------------------------------

/** Match current, verified active accounts by email; guests never need to sign in. */
const memberEmails = async (emails: string[], db: Pick<Prisma.TransactionClient, 'user'> = prisma) => new Set((emails.length ? await db.user.findMany({
  where: { OR: emails.map((email) => ({ email: { equals: email, mode: 'insensitive' as const } })), email_verified: true, membership_status: { in: ['active', 'onboarding'] } }, select: { email: true },
}) : []).map((u) => u.email.toLowerCase()));

const guestInclude = { signatures: { select: { id: true, status: true, document: { select: { id: true, title: true, required: true } } } } } as const;
type GuestRow = Prisma.EventGuestGetPayload<{ include: typeof guestInclude }>;
const ready = (g: GuestRow) => g.signatures.every((s) => !s.document.required || s.status === 'signed' || s.status === 'voided');
const doorShape = (g: GuestRow) => ({ id: g.id, full_name: g.full_name, status: g.status, is_minor: g.is_minor, checked_in_at: g.checked_in_at, ready: ready(g), unsigned: g.signatures.filter((s) => s.document.required && s.status !== 'signed' && s.status !== 'voided').map((s) => s.document.title) });

export const listGuests = async (req: EventRequest, res: Response): Promise<void> => {
  // Door staff only need the people who can walk in.
  const door = req.access === 'checkin';
  const guests = await prisma.eventGuest.findMany({ where: { event_id: req.event!.id, ...(door && { status: 'approved' as const }) }, orderBy: { created_at: 'asc' }, include: guestInclude });
  const members = door ? new Set<string>() : await memberEmails(guests.map((g) => g.email));
  res.json({
    guests: guests.map((g) => (door ? doorShape(g) : {
      ...doorShape(g), is_teenovator: members.has(g.email.toLowerCase()), email: g.email, guardian_name: g.guardian_name, guardian_email: g.guardian_email, answers: g.answers, code: g.code, created_at: g.created_at,
      feedback_rating: g.feedback_rating, feedback_text: g.feedback_text, documents: g.signatures.map((s) => ({ signature_id: s.id, title: s.document.title, status: s.status })),
    })),
  });
};

export const addGuest = async (req: EventRequest, res: Response): Promise<void> => {
  const e = req.event!;
  const b = req.body as { full_name: string; email: string; is_minor: boolean; guardian_name?: string; guardian_email?: string; status: 'approved' | 'invited' };
  if (e.status !== 'published') throw new HttpError(409, 'NOT_PUBLISHED', 'Publish the event before adding guests, so the links we email them work.');
  const guest = await prisma.$transaction(async (tx) => {
    await lockEvent(tx, e.id);
    if (await tx.eventGuest.findUnique({ where: { event_id_email: { event_id: e.id, email: b.email } } })) throw new HttpError(409, 'ALREADY_LISTED', 'Someone with that email is already on the list.');
    if (e.audience === 'teenovators' && !(await tx.user.findFirst({ where: { email: { equals: b.email, mode: 'insensitive' }, email_verified: true, membership_status: { in: ['active', 'onboarding'] } }, select: { id: true } }))) throw new HttpError(403, 'TEENOVATORS_ONLY', 'This event is for active Teenovators. Use the email on their TeenovateX account.');
    await rememberPerson({ ...b, guardian_name: b.guardian_name ?? null, guardian_email: b.guardian_email ?? null }, tx);
    return tx.eventGuest.create({ data: { event_id: e.id, full_name: b.full_name, email: b.email, is_minor: b.is_minor, guardian_name: b.is_minor ? b.guardian_name! : null, guardian_email: b.is_minor ? b.guardian_email! : null, status: b.status, code: newGuestCode() } });
  });
  await announceStatus(e, [guest]);
  await audit(req.userId!, 'hosted_event.guest_add', target(e), { guest_id: guest.id, status: b.status });
  res.status(201).json({ id: guest.id });
};

/**
 * Fixes a misspelt name or a wrong address. Anything unsigned that went to the old signer is moved to the new one
 * and sent again, because the old link may be sitting in a stranger's inbox.
 */
export const editGuest = async (req: EventRequest, res: Response): Promise<void> => {
  const e = req.event!;
  const b = req.body as { full_name: string; email: string; is_minor: boolean; guardian_name?: string; guardian_email?: string };
  const before = await prisma.eventGuest.findFirst({ where: { id: String(req.params.guestId), event_id: e.id } });
  if (!before) throw new HttpError(404, 'NOT_FOUND', 'Guest not found');
  const clash = await prisma.eventGuest.findFirst({ where: { event_id: e.id, email: b.email, id: { not: before.id } }, select: { id: true } });
  if (clash) throw new HttpError(409, 'ALREADY_LISTED', 'Someone with that email is already on the list.');
  if (e.audience === 'teenovators' && !(await prisma.user.findFirst({ where: { email: { equals: b.email, mode: 'insensitive' }, email_verified: true, membership_status: { in: ['active', 'onboarding'] } }, select: { id: true } }))) throw new HttpError(403, 'TEENOVATORS_ONLY', 'This event is for active Teenovators. Use the email on their TeenovateX account.');
  const g = await prisma.eventGuest.update({ where: { id: before.id }, data: { full_name: b.full_name, email: b.email, is_minor: b.is_minor, guardian_name: b.is_minor ? b.guardian_name! : null, guardian_email: b.is_minor ? b.guardian_email! : null } });
  await rememberPerson(g);
  // A corrected address replaces the wrong one, unless another event still uses it.
  if (g.email !== before.email && !(await prisma.eventGuest.count({ where: { email: before.email } }))) await prisma.eventPerson.deleteMany({ where: { email: before.email, past_visits: 0 } });
  const open = await prisma.eventSignature.findMany({ where: { guest_id: g.id, status: { in: ['sent', 'viewed', 'declined'] } }, omit: { signed_file: true }, include: { document: { omit: { file: true } } } });
  for (const s of open) {
    const signer = signerOf(s.document, g);
    if (signer.email === s.signer_email && signer.name === s.signer_name) continue;
    if (signer.email === s.signer_email) { await prisma.eventSignature.update({ where: { id: s.id }, data: { signer_name: signer.name } }); continue; }
    // A new row means a new link; the old one stops working.
    await prisma.eventSignature.delete({ where: { id: s.id } });
  }
  if (g.status === 'approved') await sendDocuments(e, [g.id]);
  if (g.email !== before.email) await queueMail([statusMail(e, g)]);
  await audit(req.userId!, 'hosted_event.guest_edit', target(e), { guest_id: g.id });
  res.json({ ok: true });
};

export const resendTicket = async (req: EventRequest, res: Response): Promise<void> => {
  const g = await prisma.eventGuest.findFirst({ where: { id: String(req.params.guestId), event_id: req.event!.id } });
  if (!g) throw new HttpError(404, 'NOT_FOUND', 'Guest not found');
  const queued = await queueMail([statusMail(req.event!, g, `resend:${Math.floor(Date.now() / 600_000)}`)]);
  if (!queued) throw new HttpError(429, 'RECENTLY_SENT', 'We sent it a few minutes ago. Ask them to check their spam folder.');
  res.json({ ok: true });
};

/** Organizers may go over capacity on purpose; only self-registration is held to it. */
export const setGuestStatus = async (req: EventRequest, res: Response): Promise<void> => {
  const e = req.event!;
  const { ids, status } = req.body as { ids: string[]; status: 'approved' | 'declined' | 'waitlisted' | 'cancelled' };
  const { changed, promoted } = await prisma.$transaction(async (tx) => {
    await lockEvent(tx, e.id);
    const rows = await tx.eventGuest.findMany({ where: { event_id: e.id, id: { in: ids }, status: { not: status } } });
    if (status === 'approved' && e.capacity !== null) {
      const taken = await tx.eventGuest.count({ where: { event_id: e.id, status: 'approved' } });
      if (taken + rows.length > e.capacity) throw new HttpError(409, 'EVENT_FULL', `Only ${Math.max(0, e.capacity - taken)} places remain. Move guests to the waitlist or raise the capacity first.`);
    }
    if (e.audience === 'teenovators' && (status === 'approved' || status === 'waitlisted')) {
      const members = await tx.user.findMany({ where: { OR: rows.map((g) => ({ email: { equals: g.email, mode: 'insensitive' as const } })), email_verified: true, membership_status: { in: ['active', 'onboarding'] } }, select: { email: true } });
      const allowed = new Set(members.map((u) => u.email.toLowerCase()));
      if (rows.some((g) => !allowed.has(g.email.toLowerCase()))) throw new HttpError(403, 'TEENOVATORS_ONLY', 'Only active Teenovators can be given a place at this event.');
    }

    if (status !== "approved") await tx.slotBooking.deleteMany({where:{guest_id:{in:rows.map(r=>r.id)},slot:{starts_at:{gt:new Date()}}}});
    await tx.eventGuest.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status, ...(status !== 'approved' && { checked_in_at: null, checked_in_by: null }) } });
    // Moving someone to the waitlist must not bring them straight back in.
    const promoted: EventGuest[] = status === 'waitlisted' ? [] : await promoteWaitlist(tx, e);
    return { changed: rows.map((r) => ({ ...r, status })), promoted };
  });
  await announceStatus(e, [...changed, ...promoted]);
  await audit(req.userId!, 'hosted_event.guest_status', target(e), { status, guest_ids: changed.map((g) => g.id) });
  res.json({ changed: changed.length, promoted: promoted.length });
};

export const removeGuest = async (req: EventRequest, res: Response): Promise<void> => {
  const id = String(req.params.guestId);
  const { count } = await prisma.eventGuest.deleteMany({ where: { id, event_id: req.event!.id } });
  if (count) await audit(req.userId!, 'hosted_event.guest_delete', target(req.event!), { guest_id: id });
  res.json({ ok: true });
};

export const checkIn = async (req: EventRequest, res: Response): Promise<void> => {
  const b = req.body as { code?: string; guest_id?: string; override: boolean };
  const g = await prisma.eventGuest.findFirst({ where: { event_id: req.event!.id, ...(b.guest_id ? { id: b.guest_id } : { code: b.code!.toUpperCase() }) }, include: guestInclude });
  if (!g) throw new HttpError(404, 'NOT_ON_LIST', "That ticket isn't for this event.");
  if (g.status !== 'approved') throw new HttpError(409, 'NOT_APPROVED', `${g.full_name} doesn't have a confirmed place (${g.status}).`);
  if (g.checked_in_at) { res.json({ result: 'already', guest: doorShape(g) }); return; }
  if (!ready(g)) {
    // Letting someone in without their paperwork is an organizer's call, not the door's.
    if (!b.override) { res.json({ result: 'unsigned', can_override: req.access !== 'checkin', guest: doorShape(g) }); return; }
    if (req.access === 'checkin') throw new HttpError(403, 'FORBIDDEN', 'Ask an organizer to let this person in.');
    await audit(req.userId!, 'hosted_event.checkin_unsigned', target(req.event!), { guest_id: g.id });
  }
  const at = new Date();
  const done = await prisma.eventGuest.updateMany({ where: { id: g.id, checked_in_at: null }, data: { checked_in_at: at, checked_in_by: req.userId } });
  res.json({ result: done.count ? 'in' : 'already', guest: { ...doorShape(g), checked_in_at: at } });
};

export const undoCheckIn = async (req: EventRequest, res: Response): Promise<void> => {
  await prisma.eventGuest.updateMany({ where: { id: String(req.params.guestId), event_id: req.event!.id }, data: { checked_in_at: null, checked_in_by: null } });
  res.json({ ok: true });
};

// --- emails ---------------------------------------------------------------------------------

export const listCampaigns = async (req: EventRequest, res: Response): Promise<void> => {
  const event_id = req.event!.id;
  const [campaigns, queue] = await Promise.all([
    prisma.eventCampaign.findMany({ where: { event_id }, orderBy: { created_at: 'desc' }, include: { mail: { select: { status: true } } } }),
    prisma.eventMail.groupBy({ by: ['status'], where: { event_id }, _count: true }),
  ]);
  const queued = Object.fromEntries(queue.map((q) => [q.status, q._count]));
  res.json({ campaigns: campaigns.map(({ mail, ...c }) => ({ ...c, sent: mail.filter((m) => m.status === 'sent').length, failed: mail.filter((m) => m.status === 'failed').length, total: mail.length })), mail: { sent: queued.sent ?? 0, waiting: (queued.queued ?? 0) + (queued.sending ?? 0), failed: queued.failed ?? 0 } });
};

export const createCampaign = async (req: EventRequest, res: Response): Promise<void> => {
  const e = req.event!;
  const b = req.body as { audience: string; subject: string; body: string; send_at?: string; repeat_days?: number; repeat_until?: string; test?: boolean; test_to?: string };
  if (b.test) {
    const me = await prisma.user.findUniqueOrThrow({ where: { id: req.userId }, select: { email: true, full_name: true } });
    const to = b.test_to ?? me.email;
    // Built like the real one, button included, but the button only opens the event page.
    await queueMail([{ event_id: e.id, to, subject: `[Test] ${fillEmail(b.subject, e, me.full_name)}`, html: renderEventEmail({ heading: fillEmail(b.subject, e, me.full_name), body: fillEmail(b.body, e, me.full_name), cta: { label: 'See the event', href: eventPageUrl(e.slug) }, footer: `This is a test sent by ${me.full_name}. Nobody else has received it.` }), dedupe_key: `test:${req.userId}:${Date.now()}` }]);
    await audit(req.userId!, 'hosted_event.email_test', target(e), { to });
    res.status(201).json({ test: true, to });
    return;
  }
  if (e.status !== 'published') throw new HttpError(409, 'NOT_PUBLISHED', 'Publish the event first, so the links in the email work.');
  // Past guests came to other events, which an organizer of this one has no part in.
  if (b.audience === 'past' && req.access !== 'staff') throw new HttpError(403, 'FORBIDDEN', 'Only TeenovateX admins can email people from past events.');
  const c = await prisma.eventCampaign.create({ data: { event_id: e.id, audience: b.audience, subject: b.subject, body: b.body, next_send_at: b.send_at ? new Date(b.send_at) : new Date(), repeat_days: b.repeat_days ?? null, repeat_until: b.repeat_until ? new Date(b.repeat_until) : null, created_by: req.userId } });
  await audit(req.userId!, 'hosted_event.email', target(e), { campaign_id: c.id, audience: b.audience });
  await runCampaigns();
  res.status(201).json({ id: c.id });
};

/** How many people an email would reach, shown before sending. */
export const countAudience = async (req: EventRequest, res: Response): Promise<void> => {
  const audience = String(req.query.audience);
  if (!(AUDIENCES as readonly string[]).includes(audience)) throw new HttpError(400, 'VALIDATION_ERROR', 'Unknown audience');
  if (audience === 'past' && req.access !== 'staff') throw new HttpError(403, 'FORBIDDEN', 'Only TeenovateX admins can email people from past events.');
  res.json({ count: new Set((await audienceOf(req.event!, audience)).map((p) => p.email)).size });
};

export const retryFailed = async (req: EventRequest, res: Response): Promise<void> => {
  const { count } = await prisma.eventMail.updateMany({ where: { event_id: req.event!.id, status: 'failed' }, data: { status: 'queued', attempts: 0 } });
  if (config.env !== 'test') void drainMail().catch((err) => console.error('Event mail failed:', err));
  res.json({ retried: count });
};

export const cancelCampaign = async (req: EventRequest, res: Response): Promise<void> => {
  const { count } = await prisma.eventCampaign.updateMany({ where: { id: String(req.params.campaignId), event_id: req.event!.id, status: 'scheduled' }, data: { status: 'cancelled' } });
  if (!count) throw new HttpError(409, 'NOT_SCHEDULED', 'That email has already gone out or been cancelled.');
  res.json({ ok: true });
};

// --- documents ------------------------------------------------------------------------------

const findDoc = async (req: EventRequest) => {
  const doc = await prisma.eventDocument.findFirst({ where: { id: String(req.params.docId), event_id: req.event!.id }, omit: { file: true } });
  if (!doc) throw new HttpError(404, 'NOT_FOUND', 'Document not found');
  return doc;
};

export const listDocuments = async (req: EventRequest, res: Response): Promise<void> => {
  const docs = await prisma.eventDocument.findMany({ where: { event_id: req.event!.id }, omit: { file: true }, orderBy: { created_at: 'asc' }, include: { signatures: { select: { status: true } } } });
  res.json({ documents: docs.map(({ signatures, ...d }) => ({ ...d, total: signatures.filter((s) => s.status !== 'voided').length, signed: signatures.filter((s) => s.status === 'signed').length })) });
};

export const createDocument = async (req: EventRequest, res: Response): Promise<void> => {
  if (!req.file) throw new HttpError(400, 'NO_FILE', 'Choose a PDF to add.');
  const e = req.event!;
  if ((await prisma.eventDocument.count({ where: { event_id: e.id } })) >= 10) throw new HttpError(409, 'DOCUMENT_LIMIT', 'An event can have up to 10 documents.');
  const page_count = await inspectPdf(req.file.buffer);
  const title = (req.file.originalname || 'Document').replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim().slice(0, 120) || 'Document';
  const doc = await prisma.eventDocument.create({ data: { event_id: e.id, title, page_count, file: new Uint8Array(req.file.buffer), sha256: sha256(req.file.buffer), created_by: req.userId }, omit: { file: true } });
  await audit(req.userId!, 'hosted_event.document_add', target(e), { document_id: doc.id, title });
  res.status(201).json(doc);
};

export const showDocument = async (req: EventRequest, res: Response): Promise<void> => {
  const doc = await findDoc(req);
  const signatures = await prisma.eventSignature.findMany({ where: { document_id: doc.id }, orderBy: { sent_at: 'asc' }, select: { id: true, signer_name: true, signer_email: true, status: true, sent_at: true, viewed_at: true, signed_at: true, signed_name: true, declined_at: true, decline_reason: true, reminded_at: true, guest: { select: { id: true, full_name: true, status: true } } } });
  res.json({ ...doc, signatures });
};

export const documentFile = async (req: EventRequest, res: Response): Promise<void> => {
  const doc = await findDoc(req);
  const { file } = await prisma.eventDocument.findUniqueOrThrow({ where: { id: doc.id }, select: { file: true } });
  sendPdf(res, file, doc.title);
};

export const updateDocument = async (req: EventRequest, res: Response): Promise<void> => {
  const doc = await findDoc(req);
  const b = req.body as { title?: string; signer?: 'guest' | 'guardian_if_minor'; required?: boolean; fields?: DocField[] };
  if (doc.sent_at && (b.fields || b.signer || b.title)) throw new HttpError(409, 'DOCUMENT_SENT', 'This has already been sent, so it can no longer change. Add a new document instead.');
  if (b.fields?.some((f) => f.page >= doc.page_count)) throw new HttpError(400, 'VALIDATION_ERROR', 'A field is on a page that does not exist');
  res.json(await prisma.eventDocument.update({ where: { id: doc.id }, data: { ...b, ...(b.fields && { fields: b.fields as unknown as Prisma.InputJsonValue }) }, omit: { file: true } }));
};

/** The first send freezes the document. Later sends only reach people who do not have it yet. */
export const sendDocument = async (req: EventRequest, res: Response): Promise<void> => {
  const e = req.event!;
  const doc = await findDoc(req);
  if (e.status !== 'published') throw new HttpError(409, 'NOT_PUBLISHED', 'Publish the event before sending documents.');
  if (!(doc.fields as unknown as DocField[]).some((f) => f.type === 'signature')) throw new HttpError(400, 'NO_SIGNATURE_FIELD', 'Place at least one signature field first.');
  if (!doc.sent_at) await prisma.eventDocument.update({ where: { id: doc.id }, data: { sent_at: new Date() } });
  const result = await sendDocuments(e, undefined, doc.id);
  await audit(req.userId!, 'hosted_event.document_send', target(e), { document_id: doc.id, sent: result.sent });
  res.json(result);
};

export const deleteDocument = async (req: EventRequest, res: Response): Promise<void> => {
  const doc = await findDoc(req);
  if (await prisma.eventSignature.count({ where: { document_id: doc.id, status: 'signed' } })) throw new HttpError(409, 'HAS_SIGNATURES', 'People have already signed this, so it is kept as a record.');
  await prisma.eventDocument.delete({ where: { id: doc.id } });
  await audit(req.userId!, 'hosted_event.document_delete', target(req.event!), { document_id: doc.id, title: doc.title });
  res.json({ ok: true });
};

const findSignature = async (req: EventRequest) => {
  const s = await prisma.eventSignature.findFirst({ where: { id: String(req.params.signatureId), document: { event_id: req.event!.id } }, include: { document: { omit: { file: true } }, guest: true } });
  if (!s) throw new HttpError(404, 'NOT_FOUND', 'Signature not found');
  return s;
};

export const signedFile = async (req: EventRequest, res: Response): Promise<void> => {
  const s = await findSignature(req);
  if (!s.signed_file) throw new HttpError(404, 'NOT_SIGNED', 'This has not been signed yet.');
  await audit(req.userId!, 'hosted_event.signature_view', target(req.event!), { signature_id: s.id });
  sendPdf(res, s.signed_file, `${s.document.title} - ${s.guest.full_name}`);
};

/** Sends the request again, at most once an hour. Also reopens one that was declined, using the current contact details. */
export const remindSignature = async (req: EventRequest, res: Response): Promise<void> => {
  const s = await findSignature(req);
  if (s.status === 'signed') throw new HttpError(409, 'ALREADY_SIGNED', 'This is already signed.');
  if (s.guest.status !== 'approved') throw new HttpError(409, 'NOT_APPROVED', 'This guest does not have a confirmed place.');
  const signer = signerOf(s.document, s.guest);
  const fresh = await prisma.eventSignature.update({ where: { id: s.id }, data: { reminded_at: new Date(), ...((s.status === 'declined' || s.status === 'voided') && { status: 'sent', declined_at: null, decline_reason: null, viewed_at: null, signer_name: signer.name, signer_email: signer.email }) }, omit: { signed_file: true } });
  const queued = await queueMail([signRequestMail(req.event!, fresh, s.guest, s.document.title, `manual:${Math.floor(Date.now() / 3_600_000)}`, true)]);
  if (!queued) throw new HttpError(429, 'RECENTLY_SENT', 'A reminder went out in the last hour.');
  res.json({ ok: true });
};

/** For signing in person: opens the signer's page on the organizer's own device. */
export const signatureLink = async (req: EventRequest, res: Response): Promise<void> => {
  const s = await findSignature(req);
  await audit(req.userId!, 'hosted_event.signature_link', target(req.event!), { signature_id: s.id });
  res.json({ token: makeToken('sign', s.id) });
};

export const voidSignature = async (req: EventRequest, res: Response): Promise<void> => {
  const s = await findSignature(req);
  if (s.status === 'signed') throw new HttpError(409, 'ALREADY_SIGNED', 'A signed document is kept as a record.');
  await prisma.eventSignature.update({ where: { id: s.id }, data: { status: 'voided' } });
  await audit(req.userId!, 'hosted_event.signature_void', target(req.event!), { signature_id: s.id });
  res.json({ ok: true });
};
