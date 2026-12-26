import { prisma } from '../db.js';
import { publishDecision } from '../lib/publishDecision.js';

/** Only decisions explicitly composed for scheduled delivery are picked up here. */
export const runScheduledDecisionEmails = async (now = new Date()): Promise<number> => {
  const due = await prisma.application.findMany({
    where: {
      status: { in: ['accepted', 'declined', 'waitlisted'] },
      published_at: null,
      decision_email_subject: { not: null },
      decision_email_body: { not: null },
      window: { archived_at: null, decisions_publish_at: { lte: now }, is_test: false },
    },
    include: { window: true },
    orderBy: { decided_at: 'asc' },
    take: 50,
  });
  let sent = 0;
  for (const app of due) {
    try {
      if (await publishDecision(app, app.window, app.decided_by ?? app.window.created_by ?? 'system')) sent++;
    } catch (error) {
      console.error('Scheduled decision email failed:', error);
    }
  }
  return sent;
};

export const startDecisionEmails = (intervalMs = 5 * 60_000): (() => void) => {
  const tick = () => runScheduledDecisionEmails().catch((error) => console.error('Scheduled decision job failed:', error));
  const first = setTimeout(tick, 60_000);
  const timer = setInterval(tick, intervalMs);
  return () => { clearTimeout(first); clearInterval(timer); };
};
