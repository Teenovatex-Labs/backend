import type { Request, Response } from 'express';
import { prisma } from '../../db.js';
import { HttpError } from '../../lib/errors.js';
import { eventWhen, queueMail, renderEventEmail } from '../../lib/hostedEvents/mail.js';
import { readToken, signUrl } from '../../lib/hostedEvents/links.js';
import { sealPdf, sha256, type DocField } from '../../lib/hostedEvents/pdf.js';

const find = async (token: string) => {
  const s = await prisma.eventSignature.findUnique({
    where: { id: readToken('sign', token) },
    omit: { signed_file: true },
    include: { document: { omit: { file: true } }, guest: { include: { event: true } } },
  });
  if (!s || s.status === 'voided') throw new HttpError(404, 'NOT_FOUND', 'This link is no longer valid. Ask the organizers for a new one.');
  return s;
};
const open = (status: string) => status === 'sent' || status === 'viewed';

export const showSigning = async (req: Request, res: Response): Promise<void> => {
  const s = await find(String(req.params.token));
  if (s.status === 'sent') await prisma.eventSignature.updateMany({ where: { id: s.id, status: 'sent' }, data: { status: 'viewed', viewed_at: new Date() } });
  const e = s.guest.event;
  res.json({
    title: s.document.title, page_count: s.document.page_count, fields: open(s.status) ? s.document.fields : [],
    signer_name: s.signer_name, guest_name: s.guest.full_name, for_self: s.signer_email === s.guest.email,
    status: s.status === 'sent' ? 'viewed' : s.status, signed_at: s.signed_at, signed_name: s.signed_name,
    event: { title: e.title, starts_at: e.starts_at, timezone: e.timezone }, today: today(e.timezone),
  });
};

const today = (timeZone: string) => new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone }).format(new Date());

/** The document to read, or the signed copy once it exists. */
export const signingFile = async (req: Request, res: Response): Promise<void> => {
  const s = await find(String(req.params.token));
  const file = s.status === 'signed'
    ? (await prisma.eventSignature.findUniqueOrThrow({ where: { id: s.id }, select: { signed_file: true } })).signed_file
    : (await prisma.eventDocument.findUniqueOrThrow({ where: { id: s.document_id }, select: { file: true } })).file;
  sendPdf(res, file!, s.document.title);
};

export const sendPdf = (res: Response, file: Uint8Array, title: string) => {
  res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store', 'Content-Disposition': `attachment; filename="${title.replace(/[^\w.\- ]/g, '_').slice(0, 80)}.pdf"` });
  res.send(Buffer.from(file));
};

const pngBytes = (dataUrl: string) => Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');

export const sign = async (req: Request, res: Response): Promise<void> => {
  const s = await find(String(req.params.token));
  const b = req.body as { name: string; signature: string; initials?: string; values: Record<string, string> };
  if (s.status === 'signed') { res.json({ status: 'signed' }); return; }
  if (!open(s.status)) throw new HttpError(409, 'NOT_OPEN', 'This document is no longer open for signing.');
  if (s.guest.status !== 'approved') throw new HttpError(409, 'NOT_OPEN', 'This registration is no longer active, so there is nothing to sign.');

  const fields = s.document.fields as unknown as DocField[];
  const tz = s.guest.event.timezone;
  const values: Record<string, string> = {};
  for (const f of fields) {
    if (f.type === 'signature') continue;
    if (f.type === 'initials') { if (f.required && !b.initials) throw new HttpError(400, 'FIELD_REQUIRED', 'Add your initials'); continue; }
    // The name and date are ours to write, so nobody can backdate a signature.
    if (f.type === 'date') values[f.id] = today(tz);
    else if (f.type === 'name') values[f.id] = b.name;
    else {
      const v = (b.values[f.id] ?? '').trim();
      if (f.required && (f.type === 'checkbox' ? v !== 'true' : !v)) throw new HttpError(400, 'FIELD_REQUIRED', `Please complete: ${f.label ?? 'every required field'}`);
      if (f.type !== 'checkbox' || v === 'true') values[f.id] = v;
    }
  }

  const { file } = await prisma.eventDocument.findUniqueOrThrow({ where: { id: s.document_id }, select: { file: true } });
  const now = new Date();
  const e = s.guest.event;
  const stamp = (d: Date) => `${new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeStyle: 'medium', timeZone: tz }).format(d)} (${tz})`;
  const ip = req.ip ?? null;
  const user_agent = (req.headers['user-agent'] ?? '').slice(0, 300) || null;
  let sealed: Buffer;
  try {
    sealed = await sealPdf({
      source: file, fields, values, signaturePng: pngBytes(b.signature), initialsPng: b.initials ? pngBytes(b.initials) : null,
      certificate: [
        ['Document', s.document.title],
        ['Event', `${e.title}, ${eventWhen(e)}`],
        ['Signed by', `${b.name} (link sent to ${s.signer_email})`],
        ['On behalf of', s.signer_email === s.guest.email ? 'Themselves' : `${s.guest.full_name}, as parent or guardian`],
        ['Sent', stamp(s.sent_at)],
        ['First opened', stamp(s.viewed_at ?? now)],
        ['Signed', stamp(now)],
        ['Agreed to', 'Use an electronic signature, with the same intent as signing on paper.'],
        ['IP address', ip ?? 'Not recorded'],
        ['Browser', user_agent ?? 'Not recorded'],
        ['Original file (SHA-256)', s.document.sha256],
        ['Signature ID', s.id],
      ],
    });
  } catch (err) {
    console.error('Sealing failed:', err);
    throw new HttpError(400, 'SIGNATURE_INVALID', "We couldn't read that signature. Clear it and try again.");
  }
  const done = await prisma.eventSignature.updateMany({
    where: { id: s.id, status: { in: ['sent', 'viewed'] } },
    data: { status: 'signed', signed_at: now, viewed_at: s.viewed_at ?? now, signed_name: b.name, ip, user_agent, signed_file: new Uint8Array(sealed), signed_sha256: sha256(sealed) },
  });
  if (done.count > 0) {
    await queueMail([{ event_id: e.id, to: s.signer_email, subject: `Signed: ${s.document.title}`, dedupe_key: `signed:${s.id}`, html: renderEventEmail({ heading: 'Signed. Thank you.', body: `We have your signature on "${s.document.title}" for ${e.title}. You can download your copy at any time.`, cta: { label: 'Get your copy', href: signUrl(s.id) } }) }]);
  }
  res.json({ status: 'signed' });
};

export const declineSigning = async (req: Request, res: Response): Promise<void> => {
  const s = await find(String(req.params.token));
  const { reason } = req.body as { reason?: string };
  const done = await prisma.eventSignature.updateMany({ where: { id: s.id, status: { in: ['sent', 'viewed'] } }, data: { status: 'declined', declined_at: new Date(), decline_reason: reason || null } });
  if (done.count === 0) throw new HttpError(409, 'NOT_OPEN', 'This document is no longer open for signing.');
  res.json({ status: 'declined' });
};
