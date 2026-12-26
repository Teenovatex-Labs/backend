import type { Response } from 'express';
import { prisma } from '../../db.js';
import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/errors.js';
import { config } from '../../config.js';
import { firstName } from '../../lib/hostedEvents/guests.js';
import { stopFooter } from '../../lib/hostedEvents/links.js';
import { queueMail, renderEventEmail } from '../../lib/hostedEvents/mail.js';
import { listPeople } from '../../lib/hostedEvents/people.js';
import type { AuthRequest } from '../../middleware/auth.js';

export const showPeople = async (_req: AuthRequest, res: Response): Promise<void> => {
  res.json({ people: await listPeople() });
};

/** A message that is not about one event. Only reaches people on the list who have not opted out. */
export const messagePeople = async (req: AuthRequest, res: Response): Promise<void> => {
  const b = req.body as { emails: string[]; subject: string; body: string; test: boolean; test_to?: string };
  const write = (name: string, footer: string) => { const fill = (t: string) => t.replaceAll('{name}', firstName(name)); return { subject: fill(b.subject), html: renderEventEmail({ heading: fill(b.subject), body: fill(b.body), cta: { label: 'See our events', href: config.eventsUrl }, footer }) }; };
  const batch = Date.now();
  if (b.test) {
    const me = await prisma.user.findUniqueOrThrow({ where: { id: req.userId }, select: { email: true, full_name: true } });
    const to = b.test_to ?? me.email;
    const m = write(me.full_name, `This is a test sent by ${me.full_name}. Nobody else has received it.`);
    await queueMail([{ event_id: null, to, ...m, subject: `[Test] ${m.subject}`, dedupe_key: `test:${req.userId}:${batch}` }]);
    await audit(req.userId!, 'event_people.message_test', undefined, { to });
    res.status(201).json({ sent: 1, skipped: 0, to });
    return;
  }
  const wanted = [...new Set(b.emails)];
  const [people, out] = await Promise.all([prisma.eventPerson.findMany({ where: { email: { in: wanted } } }), prisma.eventOptOut.findMany({ where: { email: { in: wanted } }, select: { email: true } })]);
  const stopped = new Set(out.map((o) => o.email));
  const to = people.filter((p) => !stopped.has(p.email));
  const sent = await queueMail(to.map((p) => ({ event_id: null, to: p.email, ...write(p.full_name, stopFooter(p.email)), dedupe_key: `people:${batch}:${p.email}` })));
  await audit(req.userId!, 'event_people.message', undefined, { sent, subject: b.subject });
  res.status(201).json({ sent, skipped: wanted.length - sent });
};

/** Forgets someone. Guest lists they are still on belong to those events and are left alone; an opt-out is kept. */
export const forgetPerson = async (req: AuthRequest, res: Response): Promise<void> => {
  const { count } = await prisma.eventPerson.deleteMany({ where: { email: String(req.params.email).toLowerCase() } });
  if (!count) throw new HttpError(404, 'NOT_FOUND', 'That person is not on the list');
  await audit(req.userId!, 'event_people.delete');
  res.json({ ok: true });
};
