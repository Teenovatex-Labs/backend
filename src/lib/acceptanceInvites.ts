import { prisma } from '../db.js';
import { config } from '../config.js';
import { HttpError } from './errors.js';
import { INVITE_DAYS, newInvitation } from './admissions.js';
import { sendAcceptance } from './admissionsEmail.js';
import type { DecisionCopy } from './decisionEmail.js';

/** Issue a new single-use link. The plaintext token is returned once and never stored. */
export const issueAcceptanceInvite = async (applicationId: string, actorId: string, emailCopy?: DecisionCopy, deliver = false) => {
  const app = await prisma.application.findUnique({ where: { id: applicationId }, include: { window: true } });
  if (!app || app.status !== 'accepted' || !app.published_at) {
    throw new HttpError(409, 'NOT_RELEASED', 'Release the acceptance decision first.');
  }
  if (app.window.is_test) throw new HttpError(409, 'TEST_WINDOW', 'Test invitations cannot create accounts.');
  const used = await prisma.invitation.findFirst({ where: { application_id: app.id, used_at: { not: null } }, select: { id: true } });
  if (used) throw new HttpError(409, 'ALREADY_JOINED', 'This invitation was already used. Check the member account before issuing another.');

  const invite = newInvitation();
  const link = `${config.appUrl}/signup?invite=${invite.token}`;
  await prisma.invitation.create({ data: {
    token_hash: invite.hash, email: app.email, role: 'member', source: 'application',
    application_id: app.id, expires_at: invite.expires, created_by: actorId,
  } });

  if (deliver) {
    const copy = emailCopy ?? (app.decision_email_subject && app.decision_email_body
      ? { subject: app.decision_email_subject, body: app.decision_email_body } : undefined);
    try {
      await sendAcceptance(app.email, invite.token, INVITE_DAYS, false, copy, app.full_name.trim().split(/\s+/)[0] || 'there');
    } catch (error) {
      await prisma.invitation.updateMany({ where: { token_hash: invite.hash }, data: { revoked_at: new Date() } });
      throw error;
    }
  }

  // Keep the previous link usable when an email fails. After success, only the new one works.
  await prisma.invitation.updateMany({
    where: { application_id: app.id, token_hash: { not: invite.hash }, used_at: null, revoked_at: null },
    data: { revoked_at: new Date() },
  });
  return { link, expires_at: invite.expires.toISOString(), email: app.email };
};
