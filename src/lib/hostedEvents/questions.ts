import type { Prisma } from '@prisma/client';
import type { Question } from '../../schemas/hostedEvents.js';
import { HttpError } from '../errors.js';

const PHONE = /^\+?[\d\s()-]{7,20}$/;

/** Keeps only answers to questions that exist, checks each kind, and insists on the required ones. */
export const cleanAnswers = (questions: Prisma.JsonValue, answers: Record<string, string>): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const q of questions as unknown as Question[]) {
    const bad = (message: string) => new HttpError(400, 'ANSWER_INVALID', `${q.label}: ${message}`);
    // Several choices travel as one per line.
    const a = q.type === 'multi' ? [...new Set((answers[q.id] ?? '').split('\n').map((x) => x.trim()).filter(Boolean))].join('\n') : (answers[q.id] ?? '').trim();
    if (!a || (q.type === 'checkbox' && a !== 'true')) {
      if (q.required) throw new HttpError(400, 'ANSWER_REQUIRED', `Please answer: ${q.label}`);
      continue;
    }
    if ((q.type === 'select' || q.type === 'multi') && a.split('\n').some((x) => !q.options?.includes(x))) throw bad('choose from the options given');
    if (q.type === 'phone' && !PHONE.test(a)) throw bad('enter a phone number');
    // Organizers click these, so only ordinary web links are kept.
    if (q.type === 'link') {
      const url = /^https?:\/\//i.test(a) ? a : `https://${a}`;
      if (!URL.canParse(url) || !new URL(url).hostname.includes('.')) throw bad('enter a web link');
      out[q.id] = url;
      continue;
    }
    out[q.id] = a;
  }
  return out;
};
