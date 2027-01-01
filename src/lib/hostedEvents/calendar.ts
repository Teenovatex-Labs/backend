import type { HostedEvent } from '@prisma/client';
import { eventPageUrl } from './links.js';

type Dated = Pick<HostedEvent, 'id' | 'slug' | 'title' | 'starts_at' | 'ends_at' | 'updated_at'>;
const utc = (d: Date) => d.toISOString().replace(/[-:]|\.\d{3}/g, '');
const endOf = (e: Dated) => e.ends_at ?? new Date(e.starts_at.getTime() + 3 * 3_600_000);

export const googleCalendarUrl = (e: Dated, place: string | null, details: string) =>
  `https://calendar.google.com/calendar/render?${new URLSearchParams({ action: 'TEMPLATE', text: e.title, dates: `${utc(e.starts_at)}/${utc(endOf(e))}`, details, ...(place && { location: place }) })}`;

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
/** Calendar files allow 75 bytes a line; longer ones continue after a space. */
const fold = (line: string) => {
  const out: string[] = [];
  let part = '';
  for (const ch of line) {
    if (Buffer.byteLength(part + ch) > 73) { out.push(part); part = ''; }
    part += ch;
  }
  return [...out, part].join('\r\n ');
};

/** The file Apple Calendar and Outlook open. The same event keeps the same UID, so adding it again updates it. */
export const calendarFile = (e: Dated, place: string | null, details: string) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//TeenovateX Labs//Events//EN', 'METHOD:PUBLISH', 'BEGIN:VEVENT', `UID:${e.id}@events.teenovatex.org`, `DTSTAMP:${utc(e.updated_at)}`, `DTSTART:${utc(e.starts_at)}`, `DTEND:${utc(endOf(e))}`,
    `SUMMARY:${esc(e.title)}`, ...(place ? [`LOCATION:${esc(place)}`] : []), `DESCRIPTION:${esc(details)}`, `URL:${eventPageUrl(e.slug)}`, 'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(e.title)}`, 'TRIGGER:-PT2H', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', ''].map(fold).join('\r\n');

export const collectionCalendar = (items:Dated[]) => [
  'BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//TeenovateX Labs//Public events//EN','METHOD:PUBLISH',
  ...items.flatMap(e=>calendarFile(e,null,eventPageUrl(e.slug)).split('\r\n').slice(4,-2)),
  'END:VCALENDAR',''
].join('\r\n');
