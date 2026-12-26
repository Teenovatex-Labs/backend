import type { Application, ApplicationWindow } from '@prisma/client';
import { prisma } from '../db.js';
import { INVITE_DAYS, RETENTION_MS, newInvitation } from './admissions.js';
import { sendAcceptance, sendDecline, sendWaitlisted } from './admissionsEmail.js';
import type { DecisionCopy, DecisionKind } from './decisionEmail.js';

export const isDecision = (s: string): s is DecisionKind => ['accepted', 'declined', 'waitlisted'].includes(s);

/** Claim an unreleased decision once, send its email, and make a failed send retryable. */
export const publishDecision = async (app: Application, window: ApplicationWindow, actorId: string, override?: DecisionCopy): Promise<boolean> => {
  if (!isDecision(app.status) || app.published_at) return false;
  const now = new Date();
  const invite = app.status === 'accepted' ? newInvitation() : null;
  const claimed = await prisma.$transaction(async (tx) => {
    const changed = await tx.application.updateMany({
      where: { id: app.id, status: app.status, published_at: null },
      data: { published_at: now, ...(app.status === 'declined' && { retention_delete_at: new Date(now.getTime() + RETENTION_MS) }) },
    });
    if (!changed.count) return false;
    if (invite) await tx.invitation.create({ data: { token_hash: invite.hash, email: app.email, role: 'member', source: 'application', application_id: app.id, expires_at: invite.expires, created_by: actorId } });
    return true;
  });
  if (!claimed) return false;
  const copy = override ?? (app.decision_email_subject && app.decision_email_body ? { subject: app.decision_email_subject, body: app.decision_email_body } : undefined);
  const firstName = app.full_name.trim().split(/\s+/)[0] || 'there';
  try {
    if (invite) await sendAcceptance(app.email, invite.token, INVITE_DAYS, window.is_test, copy, firstName);
    else if (app.status === 'declined') await sendDecline(app.email, app.decline_feedback, window.is_test, copy, firstName);
    else await sendWaitlisted(app.email, window.is_test, copy, firstName);
  } catch (error) {
    await prisma.$transaction(async (tx) => {
      await tx.application.updateMany({ where: { id: app.id, published_at: now }, data: { published_at: null, ...(app.status === 'declined' && { retention_delete_at: null }) } });
      if (invite) await tx.invitation.updateMany({ where: { token_hash: invite.hash, used_at: null }, data: { revoked_at: new Date() } });
    });
    throw error;
  }
  return true;
};
