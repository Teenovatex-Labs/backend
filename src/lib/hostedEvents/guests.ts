import type { EventGuest, EventGuestStatus, HostedEvent, Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import { eventWhen, queueMail, renderEventEmail, type Mail } from './mail.js';
import { googleCalendarUrl } from './calendar.js';
import { signUrl, ticketFileUrl, ticketUrl } from './links.js';

export const firstName = (full: string) => full.trim().split(/\s+/)[0] ?? full;

/** One event at a time, so capacity checks and the change they allow can't be split by a rival request. */
export const lockEvent = (tx: Prisma.TransactionClient, id: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;

export const isOver = (e: Pick<HostedEvent, 'starts_at' | 'ends_at'> & Partial<Pick<HostedEvent, 'kind' | 'submission_deadline'>>, now = Date.now()) => (e.kind === 'challenge' ? e.submission_deadline?.getTime() ?? Infinity : e.ends_at?.getTime() ?? e.starts_at.getTime() + 3 * 3_600_000) < now;

/** Where someone registering right now would land. Null when there is no room and no waitlist. */
export const landingStatus = async (client: Prisma.TransactionClient, e: HostedEvent): Promise<EventGuestStatus | null> => {
  if (e.waitlist_all) return 'waitlisted';
  const taken = await client.eventGuest.count({ where: { event_id: e.id, status: 'approved' } });
  if (e.capacity !== null && taken >= e.capacity) return e.waitlist_enabled ? 'waitlisted' : null;
  return e.approval_required ? 'pending' : 'approved';
};

/** Fills free places from the waitlist, longest wait first. Events that need approval are left to the organizers. */
export const promoteWaitlist = async (tx: Prisma.TransactionClient, e: HostedEvent): Promise<EventGuest[]> => {
  if (e.approval_required || e.waitlist_all || !e.waitlist_enabled || e.status !== 'published' || isOver(e)) return [];
  const taken = await tx.eventGuest.count({ where: { event_id: e.id, status: 'approved' } });
  const room = e.capacity === null ? 1000 : e.capacity - taken;
  if (room <= 0) return [];
  const next = await tx.eventGuest.findMany({ where: { event_id: e.id, status: 'waitlisted' }, orderBy: { created_at: 'asc' }, take: room });
  await tx.eventGuest.updateMany({ where: { id: { in: next.map((g) => g.id) } }, data: { status: 'approved' } });
  return next.map((g) => ({ ...g, status: 'approved' as const }));
};

const COPY: Record<EventGuestStatus, (e: HostedEvent) => { subject: string; heading: string; body: string; cta: string }> = {
  approved: (e) => ({ subject: `You're in: ${e.title}`, heading: "You're in.", body: e.kind === 'challenge' ? `${e.title}\nLaunch: ${eventWhen(e)}\n\nYour private challenge workspace is on your ticket page. ${e.launch_locked ? 'Open it at launch to reveal your prompt and personal code.' : 'Earlier work is welcome; you can submit before the deadline.'}` : `${e.title}\n${eventWhen(e)}\n\nShow this QR code at the door. Your ticket page has it too, with anything you still need to sign.`, cta: 'Open your ticket' }),
  pending: (e) => ({ subject: `We got your request: ${e.title}`, heading: 'Request received.', body: `The organizers of ${e.title} review every request. We'll email you as soon as they decide.`, cta: 'See your request' }),
  waitlisted: (e) => ({ subject: `You're on the waitlist: ${e.title}`, heading: "You're on the waitlist.", body: `You are on the waitlist for ${e.title}. This is not a confirmed place yet. If you are accepted, we will email you a confirmation and your ticket.`, cta: 'Check your status' }),
  invited: (e) => ({ subject: `You're invited: ${e.title}`, heading: "You're invited.", body: `${e.title}\n${eventWhen(e)}\n\nLet us know if you can make it.`, cta: 'Reply to the invitation' }),
  declined: (e) => ({ subject: `About your request: ${e.title}`, heading: 'Not this time.', body: `We can't offer you a place at ${e.title}. Thank you for asking, and we hope to see you at another one.`, cta: 'See details' }),
  cancelled: (e) => ({ subject: `Your place is cancelled: ${e.title}`, heading: 'Your place is cancelled.', body: `You're no longer on the list for ${e.title}.`, cta: 'See details' }),
};

/** The scannable ticket and calendar links, for any email to someone with a confirmed place. */
export const ticketParts = (e: HostedEvent, g: Pick<EventGuest, 'id' | 'full_name' | 'code'>) => ({
  ticket: { qr: ticketFileUrl(g.id, 'qr.png'), name: g.full_name, code: g.code },
  links: [
    { label: 'Add to Google Calendar', href: googleCalendarUrl(e, e.location, `Your ticket: ${ticketUrl(g.id)}`) },
    { label: 'Add to Apple or Outlook', href: ticketFileUrl(g.id, 'event.ics') },
  ],
});

export const statusMail = (e: HostedEvent, g: Pick<EventGuest, 'id' | 'email' | 'full_name' | 'status' | 'code'>, key = String(Date.now())): Mail => {
  const c = COPY[g.status](e);
  return { event_id: e.id, to: g.email, subject: c.subject, html: renderEventEmail({ heading: c.heading, body: `Hi ${firstName(g.full_name)},\n\n${c.body}`, cta: { label: c.cta, href: ticketUrl(g.id) }, ...(g.status === 'approved' && e.kind === 'event' && ticketParts(e, g)) }), dedupe_key: `status:${g.id}:${g.status}:${key}` };
};

export const signRequestMail = (
  e: HostedEvent,
  s: { id: string; signer_name: string; signer_email: string },
  g: { full_name: string; email: string },
  docTitle: string,
  key: string,
  reminder = false
): Mail => {
  const forSelf = s.signer_email === g.email;
  const who = forSelf ? 'you' : firstName(g.full_name);
  return {
    event_id: e.id,
    to: s.signer_email,
    subject: `${reminder ? 'Reminder: please' : 'Please'} sign: ${docTitle}`,
    html: renderEventEmail({
      heading: forSelf ? 'One thing to sign.' : `${firstName(g.full_name)} needs your signature.`,
      body: `Hi ${firstName(s.signer_name)},\n\nBefore ${who} can attend ${e.title} (${eventWhen(e)}), please read and sign "${docTitle}". It takes about two minutes on your phone, with nothing to print or install.`,
      cta: { label: 'Read and sign', href: signUrl(s.id) },
      footer: forSelf ? 'This link is yours. Please do not forward it.' : `You are getting this because ${firstName(g.full_name)} named you as their parent or guardian. This link is yours, so please do not forward it. If this is a mistake, open the link and choose "Decline".`,
    }),
    dedupe_key: `sign:${s.id}:${key}`,
  };
};

export const signerOf = (doc: { signer: string }, g: EventGuest) =>
  doc.signer === 'guardian_if_minor' && g.is_minor ? { name: g.guardian_name ?? '', email: g.guardian_email ?? '' } : { name: g.full_name, email: g.email };

/** Sends every already-released document to these guests, skipping anyone who has it. Used on approval and on "send". */
export const sendDocuments = async (e: HostedEvent, guestIds?: string[], documentId?: string): Promise<{ sent: number; missing: string[] }> => {
  const docs = await prisma.eventDocument.findMany({ where: { event_id: e.id, sent_at: { not: null }, ...(documentId && { id: documentId }) }, select: { id: true, title: true, signer: true } });
  const missing = new Set<string>();
  let sent = 0;
  for (const doc of docs) {
    const guests = await prisma.eventGuest.findMany({ where: { event_id: e.id, status: 'approved', ...(guestIds && { id: { in: guestIds } }), signatures: { none: { document_id: doc.id } } } });
    const mail: Mail[] = [];
    for (const g of guests) {
      const signer = signerOf(doc, g);
      if (!signer.email || !signer.name) { missing.add(g.full_name); continue; }
      const { count } = await prisma.eventSignature.createMany({ data: { document_id: doc.id, guest_id: g.id, signer_name: signer.name, signer_email: signer.email }, skipDuplicates: true });
      if (count === 0) continue;
      const s = await prisma.eventSignature.findUniqueOrThrow({ where: { document_id_guest_id: { document_id: doc.id, guest_id: g.id } }, select: { id: true, signer_name: true, signer_email: true } });
      mail.push(signRequestMail(e, s, g, doc.title, 'first'));
      sent++;
    }
    await queueMail(mail);
  }
  return { sent, missing: [...missing] };
};

/** Tells people about their new status, and sends documents to anyone just approved. */
export const announceStatus = async (e: HostedEvent, guests: EventGuest[]): Promise<void> => {
  if (guests.length === 0) return;
  await queueMail(guests.map((g) => statusMail(e, g)));
  const approved = guests.filter((g) => g.status === 'approved').map((g) => g.id);
  if (approved.length) await sendDocuments(e, approved);
};
