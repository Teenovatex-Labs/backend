import crypto from 'node:crypto';
import type { Game, GameQuestion } from './types.js';

export const TIME_LIMIT_MS = 36_000;
/** An answer chosen in time may arrive late on a weak network. It still counts, with the full time limit as its time. */
export const LATE_ARRIVAL_MS = 5 * 60_000;

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** The four answers in this player's own order: the same after a refresh, different from their neighbour's. */
export const shuffled = (q: GameQuestion, seed: string) =>
  q.options.map((o) => ({ o, k: sha(`${seed}:${q.id}:${o.id}`) })).sort((a, b) => (a.k < b.k ? -1 : 1)).map((x) => x.o);

/** What one answer is worth. `position` is the button pressed, or null when time ran out. */
export const mark = (options: { id: string; w: number }[], position: number | null, elapsed: number) => {
  const picked = position === null || elapsed > LATE_ARRIVAL_MS ? undefined : options[position];
  return { answer_id: picked?.id ?? null, weight: picked?.w ?? 0, time_ms: picked ? Math.min(Math.max(elapsed, 0), TIME_LIMIT_MS) : TIME_LIMIT_MS };
};

/**
 * What an answer earns: its weight, less up to a fifth for time. The fifth is deliberate. A slow best answer (80)
 * still beats an instant second-best one (at most 75), so knowing matters more than speed.
 */
export const pointsFor = (weight: number, timeMs: number) => Math.round(weight * (1 - 0.2 * (Math.min(timeMs, TIME_LIMIT_MS) / TIME_LIMIT_MS)));

export interface Standing { id: string; score: number; total_ms: number; finished_at: Date | null; created_at: Date }

const finish = (s: Standing) => s.finished_at?.getTime() ?? Infinity;
/** Higher score, then whoever submitted their last question first, then less answering time. */
export const byRank = (a: Standing, b: Standing) =>
  b.score - a.score || (finish(a) === finish(b) ? 0 : finish(a) - finish(b)) || a.total_ms - b.total_ms || a.created_at.getTime() - b.created_at.getTime() || (a.id < b.id ? -1 : 1);

/** The group with the best average. Groups differ in size, so totals would be unfair. */
export const strengthOf = (game: Game, answers: { question_id: string; weight: number }[]) => {
  const weights = new Map(answers.map((a) => [a.question_id, a.weight]));
  let best = game.strengths[0]!;
  let top = -1;
  for (const s of game.strengths) {
    const average = s.questions.reduce((sum, q) => sum + (weights.get(q) ?? 0), 0) / s.questions.length;
    if (average > top) [best, top] = [s, average];
  }
  return { name: best.name, line: best.line };
};
