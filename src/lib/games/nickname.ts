import { screenText } from '../contentFilter.js';

// Blocked anywhere in the name. Kept to words that do not sit inside real names.
const ANYWHERE = ['fuck', 'bitch', 'nigger', 'nigga', 'pussy', 'penis', 'vagina', 'porn', 'asshole', 'whore', 'blowjob', 'olosho', 'oloshi', 'ashawo', 'ashewo', 'hitler', 'rapist'];
// Blocked only as a whole word: "Dickson", "Mumuni" and "Odetola" are fine.
const WHOLE = ['dick', 'cock', 'sex', 'sexy', 'rape', 'nude', 'nudes', 'boobs', 'anus', 'mumu', 'werey', 'ode', 'oponu', 'yansh', 'nyash', 'toto', 'idiot', 'stupid', 'nazi', 'kill', 'xxx'];

const plain = (s: string) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[@4]/g, 'a').replace(/3/g, 'e').replace(/[1!|]/g, 'i').replace(/0/g, 'o').replace(/[$5]/g, 's').replace(/7/g, 't');
const squeeze = (s: string) => s.replace(/(.)\1+/g, '$1');

/** The cleaned nickname, or the reason it cannot be used. */
export const checkNickname = (raw: string): { ok: true; name: string } | { ok: false; message: string } => {
  const name = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  const length = [...name].length;
  if (length < 2 || length > 16) return { ok: false, message: 'Use 2 to 16 characters.' };
  if (!/^[\p{L}\p{M}\p{N} _.'’-]+$/u.test(name) || !/\p{L}/u.test(name)) return { ok: false, message: 'Use letters, with numbers if you like.' };
  if ((name.match(/\d/g) ?? []).length > 4) return { ok: false, message: 'Leave phone numbers out. Just a nickname.' };
  const letters = plain(name).replace(/[^a-z]/g, '');
  const words = plain(name).split(/[^a-z]+/);
  const rude = ANYWHERE.some((w) => letters.includes(w) || squeeze(letters).includes(squeeze(w))) || words.some((w) => WHOLE.includes(w)) || WHOLE.includes(letters);
  if (rude || !screenText(name, { accountAgeDays: 0 }).ok) return { ok: false, message: 'Please choose a different nickname.' };
  return { ok: true, name };
};

/** "Ada", then "Ada 2", "Ada 3", always within 16 characters. */
export const numbered = (name: string, n: number) => (n < 2 ? name : `${[...name].slice(0, 16 - ` ${n}`.length).join('').trimEnd()} ${n}`);
export const nicknameKey = (name: string) => name.normalize('NFC').toLowerCase();
