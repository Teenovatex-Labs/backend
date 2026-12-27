import nodemailer from 'nodemailer';
import type { HostedEvent } from '@prisma/client';
import { config } from '../../config.js';
import { prisma } from '../../db.js';
import { send as sendWithResend } from '../resend.js';

export const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const eventWhen = (e: Pick<HostedEvent, 'starts_at' | 'timezone'>) =>
  new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: e.timezone }).format(e.starts_at);

type Pictured = Pick<HostedEvent, 'starts_at' | 'timezone' | 'cover_url' | 'title'>;

/** The cover at email size. JPEG, because Outlook on Windows cannot show the WebP we store. */
const bannerUrl = (cover: string) => cover.replace(/(res\.cloudinary\.com\/[^/]+\/image\/upload\/)/, '$1c_fill,w_960,h_480,q_auto,f_jpg/');

/** The event's banner and its date in large type, as on the event page. */
const masthead = (e: Pictured) => {
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { ...o, timeZone: e.timezone }).format(e.starts_at);
  return `${e.cover_url ? `<img src="${escapeHtml(bannerUrl(e.cover_url))}" alt="${escapeHtml(e.title)}" width="480" style="display:block;width:100%;max-width:480px;height:auto;margin:28px 0 0;border:1px solid #262822;box-sizing:border-box;">` : ''}
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:28px 0 0;"><tr>
<td style="font-family:'Playfair Display',Georgia,serif;font-style:italic;font-size:76px;line-height:68px;letter-spacing:-0.05em;color:#262822;padding-right:16px;">${part({ day: 'numeric' })}</td>
<td valign="bottom" style="font-size:16px;line-height:1.35;color:#5c6055;padding-bottom:6px;"><strong style="color:#262822;">${part({ month: 'long' })}</strong><br>${part({ weekday: 'long' })}</td></tr></table>`;
};

/** The quiet, single-column layout every event email shares. `body` is plain text. */
export const renderEventEmail = (o: { event?: Pictured; heading: string; body: string; cta?: { label: string; href: string }; footer?: string; ticket?: { qr: string; name: string; code: string }; links?: { label: string; href: string }[] }) => `<!DOCTYPE html>
<html><body style="margin:0;padding:40px 16px;background:#fff9eb;font-family:Helvetica,Arial,sans-serif;color:#262822;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" style="max-width:480px;"><tr><td>
<img src="${config.siteUrl}/assets/logo-long5.png" alt="TeenovateX" height="26" style="height:26px;width:auto;display:block;">
${o.event ? masthead(o.event) : ''}
<h1 style="margin:${o.event ? 28 : 36}px 0 16px;font-size:24px;line-height:1.25;letter-spacing:-0.02em;">${escapeHtml(o.heading)}</h1>
<p style="margin:0;font-size:15px;line-height:1.7;color:#5c6055;white-space:pre-line;">${escapeHtml(o.body)}</p>
${o.ticket ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:28px 0 0;background:#ffffff;border:1px solid #262822;"><tr><td align="center" style="padding:20px 28px;">
<img src="${escapeHtml(o.ticket.qr)}" alt="Your QR code. If it does not show, open your ticket or give the code below." width="200" height="200" style="display:block;width:200px;height:200px;">
<p style="margin:14px 0 0;font-size:15px;font-weight:600;color:#262822;">${escapeHtml(o.ticket.name)}</p>
<p style="margin:4px 0 0;font-family:Courier,monospace;font-size:14px;letter-spacing:0.14em;color:#5c6055;">${escapeHtml(o.ticket.code)}</p></td></tr></table>` : ''}
${o.cta ? `<p style="margin:28px 0 0;"><a href="${escapeHtml(o.cta.href)}" style="display:inline-block;background:#262822;color:#fff9eb;text-decoration:none;font-weight:600;font-size:14px;padding:13px 22px;border-radius:6px;">${escapeHtml(o.cta.label)}</a></p>` : ''}
${o.links?.length ? `<p style="margin:20px 0 0;font-size:14px;line-height:1.9;color:#5c6055;">${o.links.map((l) => `<a href="${escapeHtml(l.href)}" style="color:#262822;">${escapeHtml(l.label)}</a>`).join(' &nbsp;&middot;&nbsp; ')}</p>` : ''}
<p style="margin:40px 0 0;padding-top:16px;border-top:1px solid #d9d6c9;font-size:12px;line-height:1.6;color:#5c6055;">${escapeHtml(o.footer ?? 'You are getting this because of an event you are part of at TeenovateX Labs.')}</p>
</td></tr></table></td></tr></table></body></html>`;

export type Mail = { event_id: string | null; to: string; subject: string; html: string; dedupe_key: string; campaign_id?: string };

/** Adds emails to the queue. Anything already queued under the same key is skipped. */
export const queueMail = async (mail: Mail[]): Promise<number> => {
  if (mail.length === 0) return 0;
  const { count } = await prisma.eventMail.createMany({ data: mail, skipDuplicates: true });
  if (count > 0 && config.env !== 'test') setImmediate(() => void drainMail().catch((e) => console.error('Event mail failed:', e)));
  return count;
};

const { gmailUser, gmailPassword, dailyLimit } = config.eventMail;
const gmail = gmailUser && gmailPassword ? nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, pool: true, maxConnections: 2, auth: { user: gmailUser, pass: gmailPassword } }) : null;

const deliver = async (m: { to: string; subject: string; html: string }) => {
  if (gmail) await gmail.sendMail({ from: `"TeenovateX Events" <${gmailUser}>`, to: m.to, subject: m.subject, html: m.html });
  else await sendWithResend(m.to, m.subject, m.html, 'Event email', `${m.subject} ${/href="([^"]+)"/.exec(m.html)?.[1] ?? ''}`);
};

const MAX_ATTEMPTS = 4;
const DAY = 86_400_000;
let draining = false;

/** Sends what is queued, oldest first, up to the rolling 24-hour limit. */
export const drainMail = async (now = new Date(), limit = dailyLimit, sendOne: typeof deliver = deliver): Promise<number> => {
  if (draining) return 0;
  draining = true;
  let sent = 0;
  try {
    // A server restart mid-send leaves rows claimed; hand them back.
    await prisma.eventMail.updateMany({ where: { status: 'sending', claimed_at: { lt: new Date(now.getTime() - 10 * 60_000) } }, data: { status: 'queued' } });
    const used = await prisma.eventMail.count({ where: { status: 'sent', sent_at: { gt: new Date(now.getTime() - DAY) } } });
    const batch = await prisma.eventMail.findMany({ where: { status: 'queued' }, orderBy: [{ attempts: 'asc' }, { created_at: 'asc' }], take: Math.max(0, limit - used) });
    for (const m of batch) {
      const claimed = await prisma.eventMail.updateMany({ where: { id: m.id, status: 'queued' }, data: { status: 'sending', claimed_at: new Date(), attempts: { increment: 1 } } });
      if (claimed.count === 0) continue;
      try {
        await sendOne(m);
        await prisma.eventMail.updateMany({ where: { id: m.id }, data: { status: 'sent', sent_at: new Date() } });
        sent++;
      } catch (err) {
        console.error(`Event mail ${m.id} failed:`, err instanceof Error ? err.message : err);
        await prisma.eventMail.updateMany({ where: { id: m.id }, data: { status: m.attempts + 1 >= MAX_ATTEMPTS ? 'failed' : 'queued' } });
      }
    }
  } finally {
    draining = false;
  }
  return sent;
};
