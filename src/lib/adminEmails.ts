import { config } from '../config.js';
import { prisma } from '../db.js';
import { audit } from './audit.js';

/** True when a person, not this list, last took admin away from the account. */
const adminWasRemoved = async (userId: string): Promise<boolean> => {
  const changes = await prisma.auditLog.findMany({
    where: { action: 'user.role', target_id: userId, actor_id: { not: null } },
    orderBy: { created_at: 'desc' },
    select: { meta: true },
  });
  const last = changes.map((c) => c.meta as { from?: string; to?: string } | null).find((m) => m?.from === 'admin' || m?.to === 'admin');
  return !!last && last.to !== 'admin';
};

/**
 * Makes someone an admin if their email is on the ADMIN_EMAILS list. Only call this once the address
 * has been proven to be theirs (email code or Google), so nobody can get admin by typing an email.
 */
export const promoteIfAdminEmail = async (user: { id: string; email: string; role: string }): Promise<boolean> => {
  const email = user.email.toLowerCase();
  if (user.role === 'admin' || !(email === config.superAdminEmail || config.adminEmails.includes(email))) return false;
  if (email !== config.superAdminEmail && (await adminWasRemoved(user.id))) return false;
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { role: 'admin' } });
    await audit(null, 'user.role', { type: 'user', id: user.id }, { from: user.role, to: 'admin', via: 'ADMIN_EMAILS' }, tx);
  });
  return true;
};
