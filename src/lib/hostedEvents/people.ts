import type { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';

type Details = { email: string; full_name: string; is_minor: boolean; guardian_name: string | null; guardian_email: string | null };

/** Adds someone to the lasting list of people, or brings their details up to date. */
export const rememberPerson = async (p: Details, client: Prisma.TransactionClient = prisma): Promise<void> => {
  const data = { full_name: p.full_name, is_minor: p.is_minor, guardian_name: p.is_minor ? p.guardian_name : null, guardian_email: p.is_minor ? p.guardian_email : null, last_seen: new Date() };
  await client.eventPerson.upsert({ where: { email: p.email }, create: { email: p.email, ...data }, update: data });
};

/** Everyone, newest first, with how many events they came to (not counting `exceptEvent`). */
export const listPeople = async (exceptEvent?: string) => {
  const other = exceptEvent ? { event_id: { not: exceptEvent } } : {};
  const [people, signed, came, out] = await Promise.all([
    prisma.eventPerson.findMany({ orderBy: { last_seen: 'desc' } }),
    prisma.eventGuest.groupBy({ by: ['email'], where: other, _count: true }),
    prisma.eventGuest.groupBy({ by: ['email'], where: { ...other, checked_in_at: { not: null } }, _count: true }),
    prisma.eventOptOut.findMany({ select: { email: true } }),
  ]);
  const signedBy = new Map(signed.map((s) => [s.email, s._count]));
  const cameBy = new Map(came.map((s) => [s.email, s._count]));
  const stopped = new Set(out.map((o) => o.email));
  return people.map(({ past_visits, ...p }) => ({ ...p, events: (signedBy.get(p.email) ?? 0) + past_visits, visits: (cameBy.get(p.email) ?? 0) + past_visits, opted_out: stopped.has(p.email) }));
};
