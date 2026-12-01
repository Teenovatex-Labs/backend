import type { InviteRole } from '@prisma/client';
import { config } from '../config.js';
import { renderEmailShell } from './emailTemplate.js';
import { send } from './resend.js';

export const sendAccessInvitation = (email: string, role: Extract<InviteRole, 'tutor' | 'partner'>, token: string, days: number) => {
  const link = `${config.appUrl}/signup?invite=${encodeURIComponent(token)}`;
  const label = role === 'tutor' ? 'tutor' : 'partner';
  return send(
    email,
    `Your TeenovateX ${label} invitation`,
    renderEmailShell({
      preheader: 'A TeenovateX admin invited you to join.',
      eyebrow: 'Team invitation',
      heading: 'You&rsquo;re invited.',
      bodyHtml: `<p style="margin:0 0 12px;">An administrator invited you to join TeenovateX as a ${label}. Create your account with this email address. The invitation works once and expires in ${days} days.</p>`,
      ctaLabel: 'Create my account',
      ctaHref: link,
      footerNote: 'This invitation only works for the email address it was sent to. If you did not expect it, ignore this email.',
    }),
    'Access invitation',
    link
  );
};
