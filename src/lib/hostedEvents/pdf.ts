import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, type PDFFont } from 'pdf-lib';
import { HttpError } from '../errors.js';
import { checkPdf } from '../attachments.js';

export type FieldType = 'signature' | 'initials' | 'name' | 'date' | 'text' | 'checkbox';
/** Position and size are fractions of the page as displayed, measured from its top left. */
export type DocField = { id: string; type: FieldType; page: number; x: number; y: number; w: number; h: number; label?: string; required: boolean };

export const sha256 = (b: Uint8Array) => crypto.createHash('sha256').update(b).digest('hex');

// The fonts built into PDF have no ẹ, ọ or ṣ, which many of our names need. DejaVu does.
const require = createRequire(import.meta.url);
const FONT = path.join(path.dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf', 'DejaVuSans.ttf');
let fontBytes: Buffer | null = null;

export const MAX_DOC_BYTES = 3 * 1024 * 1024;

/** Checks an uploaded document and returns its page count. */
export const inspectPdf = async (buffer: Buffer): Promise<number> => {
  if (buffer.length > MAX_DOC_BYTES) throw new HttpError(400, 'INVALID_PDF', 'The document must be under 3 MB.');
  checkPdf(buffer);
  let pages: ReturnType<PDFDocument['getPages']>;
  try {
    pages = (await PDFDocument.load(buffer)).getPages();
  } catch {
    throw new HttpError(400, 'INVALID_PDF', "We couldn't read that PDF. If it has a password, remove it and try again.");
  }
  if (pages.length > 30) throw new HttpError(400, 'INVALID_PDF', 'The document can have up to 30 pages.');
  if (pages.some((p) => p.getRotation().angle % 360 !== 0)) throw new HttpError(400, 'INVALID_PDF', 'This PDF has rotated pages. Export it again with the pages upright.');
  return pages.length;
};

const fit = (font: PDFFont, text: string, w: number, h: number) => {
  let size = Math.min(12, h * 0.7);
  while (size > 5 && font.widthOfTextAtSize(text, size) > w) size -= 0.5;
  return size;
};

const wrap = (font: PDFFont, text: string, size: number, width: number) => {
  const lines: string[] = [];
  let line = '';
  // Long unbroken strings (hashes, browser names) are split too.
  for (const word of text.split(' ').flatMap((x) => x.match(/.{1,64}/gu) ?? [''])) {
    const next = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(next, size) > width) { lines.push(line); line = word; } else line = next;
  }
  return [...lines, line];
};

export type SealInput = {
  source: Uint8Array;
  fields: DocField[];
  /** Text values and "true" for ticked boxes, by field id. */
  values: Record<string, string>;
  signaturePng: Buffer;
  initialsPng: Buffer | null;
  certificate: [string, string][];
};

/** Writes the answers onto the pages and adds a certificate page saying who signed, when and from where. */
export const sealPdf = async (o: SealInput): Promise<Buffer> => {
  const pdf = await PDFDocument.load(o.source);
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont((fontBytes ??= fs.readFileSync(FONT)), { subset: true });
  const ink = rgb(0.15, 0.16, 0.13);
  const signature = await pdf.embedPng(o.signaturePng);
  const initials = o.initialsPng ? await pdf.embedPng(o.initialsPng) : null;
  const pages = pdf.getPages();

  for (const f of o.fields) {
    const page = pages[f.page];
    if (!page) continue;
    // What readers show is the crop box, which may not start at 0,0.
    const box = page.getCropBox();
    const w = f.w * box.width;
    const h = f.h * box.height;
    const x = box.x + f.x * box.width;
    const y = box.y + (1 - f.y) * box.height - h;
    if (f.type === 'signature' || f.type === 'initials') {
      const img = f.type === 'signature' ? signature : initials;
      if (!img) continue;
      const s = img.scaleToFit(w, h);
      page.drawImage(img, { x, y: y + (h - s.height) / 2, width: s.width, height: s.height });
      continue;
    }
    const value = (o.values[f.id] ?? '').normalize('NFC');
    if (!value) continue;
    if (f.type === 'checkbox') {
      const s = Math.min(w, h);
      page.drawLine({ start: { x: x + s * 0.2, y: y + s * 0.5 }, end: { x: x + s * 0.42, y: y + s * 0.25 }, thickness: 1.5, color: ink });
      page.drawLine({ start: { x: x + s * 0.42, y: y + s * 0.25 }, end: { x: x + s * 0.82, y: y + s * 0.78 }, thickness: 1.5, color: ink });
      continue;
    }
    const size = fit(font, value, w, h);
    page.drawText(value, { x, y: y + (h - size) / 2 + size * 0.2, size, font, color: ink });
  }

  const cert = pdf.addPage([595, 842]);
  cert.drawText('Signature certificate', { x: 56, y: 762, size: 20, font, color: ink });
  let y = 722;
  for (const [label, value] of o.certificate) {
    cert.drawText(label, { x: 56, y, size: 8, font, color: rgb(0.36, 0.38, 0.33) });
    for (const line of wrap(font, value.normalize('NFC').replace(/[\r\n\t]+/g, ' '), 10, 483)) { y -= 14; cert.drawText(line, { x: 56, y, size: 10, font, color: ink }); }
    y -= 22;
  }
  const s = signature.scaleToFit(200, 70);
  cert.drawImage(signature, { x: 56, y: Math.max(40, y - s.height), width: s.width, height: s.height });
  return Buffer.from(await pdf.save());
};
