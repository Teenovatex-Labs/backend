import type { EventCampaign, HostedEvent, Prisma } from '@prisma/client';
import { prisma } from '../db.js';
import { firstName, signRequestMail } from '../lib/hostedEvents/guests.js';
import { eventPageUrl, manageUrl, signUrl, stopUrl, ticketUrl } from '../lib/hostedEvents/links.js';
import { drainMail, eventWhen, queueMail, renderEventEmail, type Mail } from '../lib/hostedEvents/mail.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const unsigned = { status: { in: ['sent', 'viewed'] as ('sent' | 'viewed')[] } };

type Person = { email: string; name: string; cta: { label: string; href: string }; footer?: string };

export const audienceOf = async (e: HostedEvent, audience: string): Promise<Person[]> => {
  if (audience === 'organizers') {
    const team = await prisma.eventOrganizer.findMany({ where: { event_id: e.id }, include: { user: { select: { email: true, full_name: true } } } });
    return team.map((t) => ({ email: t.user.email, name: t.user.full_name, cta: { label: 'Open the event', href: manageUrl(e.id) } }));
  }
  if (audience === 'unsigned') {
    // Goes to whoever has to sign, which for a minor is the parent.
    const open = await prisma.eventSignature.findMany({ where: { ...unsigned, document: { event_id: e.id }, guest: { status: 'approved' } }, select: { id: true, signer_name: true, signer_email: true } });
    return open.map((s) => ({ email: s.signer_email, name: s.signer_name, cta: { label: 'Read and sign', href: signUrl(s.id) } }));
  }
  if (audience === 'past') {
    // Everyone who actually turned up to an earlier event, once each, unless they opted out or are already on this list.
    const [came, out, listed] = await Promise.all([
      prisma.eventGuest.findMany({ where: { event_id: { not: e.id }, checked_in_at: { not: null } }, orderBy: { checked_in_at: 'desc' }, distinct: ['email'], select: { email: true, full_name: true } }),
      prisma.eventOptOut.findMany({ select: { email: true } }),
      prisma.eventGuest.findMany({ where: { event_id: e.id }, select: { email: true } }),
    ]);
    const skip = new Set([...out, ...listed].map((x) => x.email));
    return came.filter((g) => !skip.has(g.email)).map((g) => ({ email: g.email, name: g.full_name, cta: { label: 'See the event', href: eventPageUrl(e.slug) }, footer: `You are getting this because you came to one of our events. Don't want these? Unsubscribe: ${stopUrl(g.email)}` }));
  }
  const where: Prisma.EventGuestWhereInput = audience === 'all' ? { status: { in: ['approved', 'pending', 'waitlisted', 'invited'] } }
    : audience === 'guardians' ? { status: 'approved', is_minor: true, guardian_email: { not: null } }
    : audience === 'checked_in' ? { checked_in_at: { not: null } }
    : { status: audience as 'approved' | 'pending' | 'waitlisted' };
  const guests = await prisma.eventGuest.findMany({ where: { event_id: e.id, ...where } });
  const eventPage = { label: 'See the event', href: eventPageUrl(e.slug) };
  return guests.map((g) => audience === 'guardians' ? { email: g.guardian_email!, name: g.guardian_name ?? 'there', cta: eventPage } : { email: g.email, name: g.full_name, cta: { label: 'Open your ticket', href: ticketUrl(g.id) } });
};

export const fillEmail = (text: string, e: HostedEvent, name: string) => text.replaceAll('{name}', firstName(name)).replaceAll('{event}', e.title).replaceAll('{date}', eventWhen(e));

/** Puts every email that is due into the queue, and moves repeating ones to their next date. */
export const runCampaigns = async (now = new Date()): Promise<number> => {
  const due = await prisma.eventCampaign.findMany({ where: { status: 'scheduled', next_send_at: { lte: now } }, include: { event: true } });
  let queued = 0;
  for (const c of due) {
    const e = c.event;
    const next = nextRun(c, e, now);
    // The mail goes in before the date moves on; if we stop in between, the keys below prevent a second copy.
    const seen = new Set<string>();
    const people = e.status === 'published' ? (await audienceOf(e, c.audience)).filter((p) => !seen.has(p.email) && seen.add(p.email)) : [];
    queued += await queueMail(people.map((p) => ({ event_id: e.id, campaign_id: c.id, to: p.email, subject: fillEmail(c.subject, e, p.name), html: renderEventEmail({ heading: fillEmail(c.subject, e, p.name), body: fillEmail(c.body, e, p.name), cta: p.cta, footer: p.footer }), dedupe_key: `campaign:${c.id}:${c.runs}:${p.email}` })));
    await prisma.eventCampaign.updateMany({ where: { id: c.id, runs: c.runs, status: 'scheduled' }, data: { runs: { increment: 1 }, ...(next ? { next_send_at: next } : { status: 'done' }) } });
  }
  return queued;
};

const nextRun = (c: EventCampaign, e: HostedEvent, now: Date): Date | null => {
  if (!c.repeat_days) return null;
  const until = c.repeat_until ?? e.starts_at;
  let next = c.next_send_at.getTime();
  // After downtime, skip missed dates rather than sending them all at once.
  while (next <= now.getTime()) next += c.repeat_days * DAY;
  return next <= until.getTime() ? new Date(next) : null;
};

/** The automatic ones: a day before, an hour before, and nudges for unsigned documents. */
export const runEventReminders = async (now = new Date()): Promise<number> => {
  let queued = 0;
  const soon = await prisma.hostedEvent.findMany({ where: { status: 'published', starts_at: { gt: now, lte: new Date(now.getTime() + 60 * DAY) } } });
  for (const e of soon) {
    const left = e.starts_at.getTime() - now.getTime();
    if (e.auto_reminders && left <= DAY) {
      const which = left <= HOUR ? '1h' : '24h';
      // Someone who got their ticket minutes ago does not need reminding about it.
      const guests = await prisma.eventGuest.findMany({ where: { event_id: e.id, status: 'approved', checked_in_at: null, updated_at: { lt: new Date(now.getTime() - HOUR) } } });
      queued += await queueMail(guests.map((g) => ({ event_id: e.id, to: g.email, subject: which === '1h' ? `Starting soon: ${e.title}` : `Coming up: ${e.title}`, dedupe_key: `remind:${which}:${g.id}:${e.starts_at.getTime()}`, html: renderEventEmail({ heading: which === '1h' ? 'Starting soon.' : 'See you soon.', body: `Hi ${firstName(g.full_name)},\n\n${e.title}\n${eventWhen(e)}${e.location ? `\n${e.location}` : ''}\n\nHave your ticket ready at the door.`, cta: { label: 'Open your ticket', href: ticketUrl(g.id) } }) })));
    }
    if (e.sign_reminder_days > 0) {
      const wait = new Date(now.getTime() - e.sign_reminder_days * DAY);
      const open = await prisma.eventSignature.findMany({
        where: { ...unsigned, sent_at: { lte: wait }, OR: [{ reminded_at: null }, { reminded_at: { lte: wait } }], document: { event_id: e.id }, guest: { status: 'approved' } },
        select: { id: true, signer_name: true, signer_email: true, document: { select: { title: true } }, guest: { select: { full_name: true, email: true } } },
      });
      const day = now.toISOString().slice(0, 10);
      const mail: Mail[] = open.map((s) => signRequestMail(e, s, s.guest, s.document.title, `auto:${day}`, true));
      queued += await queueMail(mail);
      await prisma.eventSignature.updateMany({ where: { id: { in: open.map((s) => s.id) } }, data: { reminded_at: now } });
    }
  }
  // Within a day of the end, so switching this on later does not write to guests of old events.
  const over = await prisma.hostedEvent.findMany({ where: { status: 'published', feedback_email: true, starts_at: { lt: now, gt: new Date(now.getTime() - 8 * DAY) } } });
  for (const e of over) {
    const end = e.ends_at?.getTime() ?? e.starts_at.getTime() + 3 * HOUR;
    if (now.getTime() < end + HOUR || now.getTime() > end + DAY) continue;
    // If nobody was scanned in, the door was not in use, so everyone who was going is asked.
    const used = await prisma.eventGuest.count({ where: { event_id: e.id, checked_in_at: { not: null } } });
    const guests = await prisma.eventGuest.findMany({ where: { event_id: e.id, status: 'approved', feedback_rating: null, ...(used > 0 && { checked_in_at: { not: null } }) } });
    queued += await queueMail(guests.map((g) => ({ event_id: e.id, to: g.email, subject: `How was ${e.title}?`, dedupe_key: `feedback:${g.id}`, html: renderEventEmail({ heading: 'How was it?', body: `Hi ${firstName(g.full_name)},\n\nThank you for coming to ${e.title}. Tell us how it went. It takes less than a minute.`, cta: { label: 'Leave feedback', href: ticketUrl(g.id) } }) })));
  }
  return queued;
};

/** Every minute: queue what is due, then send. Returns a stop function. */
export function startEventMail(intervalMs = 60_000): () => void {
  const tick = async () => {
    try {
      await runCampaigns();
      await runEventReminders();
      await drainMail();
    } catch (err) {
      console.error('Event mail run failed:', err);
    }
  };
  const first = setTimeout(tick, 10_000);
  const timer = setInterval(tick, intervalMs);
  return () => { clearTimeout(first); clearInterval(timer); };
}
