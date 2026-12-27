import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { renderEmailShell } from './emailTemplate.js';
import { send } from './resend.js';
import { testRecipientAllowed } from './testWindow.js';

export type DecisionKind = 'accepted' | 'declined' | 'waitlisted';
export type DecisionCopy = { subject: string; body: string };

export const defaultDecisionCopy = (kind: DecisionKind): DecisionCopy => ({
  accepted: { subject: 'You are in: welcome to TeenovateX', body: 'Congratulations, {first_name}! Your application was accepted. Use the button below to create your account. Your invitation works once and expires in 14 days.' },
  declined: { subject: 'Your TeenovateX application', body: 'Thank you for applying, {first_name}. We were not able to offer you a place in this round. You are welcome to apply again in a future window.' },
  waitlisted: { subject: 'Your TeenovateX application: waitlisted', body: 'Hi {first_name}, you are on the waitlist. We liked your application, but this round is full. We will contact you with an update or clear next steps.' },
})[kind];

const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const personalize = (value: string, firstName: string) => value.replace(/\{first_name\}/g, firstName);

export const renderDecision = (kind: DecisionKind, firstName: string, link: string, copy?: DecisionCopy, test = false) => {
  const chosen = copy ?? defaultDecisionCopy(kind);
  const subject = `${test ? '[TEST] ' : ''}${personalize(chosen.subject, firstName)}`;
  const body = personalize(chosen.body, firstName);
  const html = renderEmailShell({
    preheader: kind === 'accepted' ? 'Your application was accepted.' : 'An update on your application.',
    eyebrow: 'Application decision',
    heading: kind === 'accepted' ? 'You’re in.' : kind === 'declined' ? 'Not this time.' : 'On the waitlist.',
    bodyHtml: `<p style="margin:0;white-space:pre-line;">${escape(body)}</p>`,
    ctaLabel: kind === 'accepted' ? 'Create my account' : 'View my application',
    ctaHref: link,
    footerNote: kind === 'accepted' ? 'This invitation is private and works only for the email address it was sent to.' : 'Thank you for being part of TeenovateX.',
  });
  return { subject, html, body };
};

const gmail = config.eventMail.gmailUser && config.eventMail.gmailPassword
  ? nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: config.eventMail.gmailUser, pass: config.eventMail.gmailPassword } })
  : null;

export const sendDecision = async (to: string, kind: DecisionKind, firstName: string, link: string, copy?: DecisionCopy, test = false) => {
  if (test && !(await testRecipientAllowed(to))) return;
  const rendered = renderDecision(kind, firstName, link, copy, test);
  if (gmail) {
    const result = await gmail.sendMail({ from: `"TeenovateX Labs" <${config.eventMail.gmailUser}>`, to, subject: rendered.subject, html: rendered.html });
    if (!result.accepted.some((address) => (typeof address === 'string' ? address : address.address).toLowerCase() === to.toLowerCase()) || result.rejected.length) {
      throw new Error('Mail server did not accept the decision email recipient');
    }
  } else {
    // The generic Resend helper logs and returns in development without a key.
    // That must never turn a real decision into a falsely "sent" one.
    if (!config.resend.apiKey) throw new Error('No decision email provider is configured');
    await send(to, rendered.subject.replace(/^\[TEST\] /, ''), rendered.html, 'Application decision', kind, { test });
  }
};
