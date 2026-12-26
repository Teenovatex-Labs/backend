import crypto from 'node:crypto';
import { config } from '../../config.js';
import { HttpError } from '../errors.js';

// Guests and signers have no account: their emailed link is their key. The key is derived from the
// row's id with a server secret, so it can be re-sent in any email without ever being stored.
// "_" joins the parts because the web app's router ignores paths that contain a dot.
type Kind = 'ticket' | 'sign' | 'stop';
const KEY = crypto.createHmac('sha256', config.jwt.access).update('event-links').digest();
const mac = (kind: Kind, id: string) => crypto.createHmac('sha256', KEY).update(`${kind}:${id}`).digest('hex').slice(0, 40);

export const makeToken = (kind: Kind, id: string) => `${id}_${mac(kind, id)}`;

export const readToken = (kind: Kind, token: string): string => {
  const [id = '', sig = ''] = token.split('_');
  const want = Buffer.from(mac(kind, id));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) throw new HttpError(404, 'NOT_FOUND', 'This link is not valid.');
  return id;
};

export const ticketUrl = (guestId: string) => `${config.eventsUrl}/ticket/${makeToken('ticket', guestId)}`;
/** The QR code as a picture, and the event as a calendar file, for showing and linking inside emails. */
export const ticketFileUrl = (guestId: string, file: 'qr.png' | 'event.ics') => `${config.apiUrl}/api/v1/hosted-events/ticket/${makeToken('ticket', guestId)}/${file}`;
export const signUrl = (signatureId: string) => `${config.eventsUrl}/sign/${makeToken('sign', signatureId)}`;
export const manageUrl = (eventId: string) => `${config.adminUrl}/admin/events/${eventId}`;
export const eventPageUrl = (slug: string) => `${config.eventsUrl}/${slug}`;

// The address itself is the id here, so it is encoded to survive in a path (and to contain no dot).
export const stopUrl = (email: string) => `${config.eventsUrl}/stop/${makeToken('stop', Buffer.from(email).toString('hex'))}`;
export const stopFooter = (email: string) => `You are getting this because you signed up for one of our events. Don't want these? Unsubscribe: ${stopUrl(email)}`;
export const readStop = (token: string) => Buffer.from(readToken('stop', token), 'hex').toString();

// No 0/O/1/I/L, so a code can be read out at the door when a camera will not cooperate.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const newGuestCode = () => Array.from({ length: 10 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
