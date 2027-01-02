import { PDFDocument } from 'pdf-lib';
import request from 'supertest';
import sharp from 'sharp';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { prisma } from '../src/db.js';
import { runCampaigns, runEventReminders } from '../src/jobs/eventMail.js';
import { makeToken, stopUrl } from '../src/lib/hostedEvents/links.js';
import { drainMail } from '../src/lib/hostedEvents/mail.js';
import { makeUser } from './factories.js';
import { resetDb } from './helpers.js';

const API = '/api/v1/hosted-events';
const HOUR = 3_600_000;
const at = (h: number) => new Date(Date.now() + h * HOUR);
type Auth = { Authorization: string };

const makeEvent = (over: Record<string, unknown> = {}) =>
  prisma.hostedEvent.create({ data: { slug: `e-${Math.random().toString(36).slice(2, 9)}`, title: 'Build Day', description: 'Come and build.', starts_at: at(240), status: 'published', cover_url: 'https://x.test/c.webp', location: '12 Secret Road', ...over } });
const adult = (n: string, over: Record<string, unknown> = {}) => ({ full_name: `Guest ${n}`, email: `${n}@example.com`, is_minor: false, ...over });
const teen = (n: string, over: Record<string, unknown> = {}) => adult(n, { is_minor: true, guardian_name: 'Mama Bisi', guardian_email: `parent-${n}@example.com`, ...over });
const register = (slug: string, body: object) => request(app).post(`${API}/${slug}/register`).send(body);
const guest = (email: string) => prisma.eventGuest.findFirstOrThrow({ where: { email } });
const mailTo = (to: string) => prisma.eventMail.findMany({ where: { to }, orderBy: { created_at: 'asc' } });
const pdf = async (pages = 2) => { const d = await PDFDocument.create(); for (let i = 0; i < pages; i++) d.addPage([595, 842]); return Buffer.from(await d.save({ useObjectStreams: false })); };
const png = async () => `data:image/png;base64,${(await sharp({ create: { width: 200, height: 60, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer()).toString('base64')}`;
const FIELDS = [
  { id: 's1', type: 'signature', page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06, required: true },
  { id: 'i1', type: 'initials', page: 0, x: 0.8, y: 0.9, w: 0.1, h: 0.04, required: true },
  { id: 'n1', type: 'name', page: 1, x: 0.1, y: 0.7, w: 0.3, h: 0.03, required: true },
  { id: 'd1', type: 'date', page: 1, x: 0.5, y: 0.8, w: 0.2, h: 0.03, required: true },
  { id: 't1', type: 'text', page: 0, x: 0.1, y: 0.5, w: 0.5, h: 0.03, label: 'Allergies', required: true },
];
const releaseDoc = async (auth: Auth, eventId: string) => {
  const up = await request(app).post(`${API}/manage/${eventId}/documents`).set(auth).attach('file', await pdf(), { filename: 'Consent_form.pdf', contentType: 'application/pdf' });
  expect(up.status).toBe(201);
  expect((await request(app).patch(`${API}/manage/${eventId}/documents/${up.body.id}`).set(auth).send({ fields: FIELDS })).status).toBe(200);
  const sent = await request(app).post(`${API}/manage/${eventId}/documents/${up.body.id}/send`).set(auth);
  expect(sent.status).toBe(200);
  return up.body.id as string;
};

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

describe('publishing and access', () => {
  it('will not publish without a cover, and keeps drafts out of sight', async () => {
    const admin = await makeUser({ role: 'admin' });
    const { body: e } = await request(app).post(`${API}/manage`).set(admin.auth).send({ title: 'Build Day', starts_at: at(48).toISOString() });
    expect(e).toMatchObject({ status: 'draft', slug: 'build-day' });
    expect((await request(app).get(`${API}/build-day`)).status).toBe(404);
    expect((await request(app).patch(`${API}/manage/${e.id}`).set(admin.auth).send({ status: 'published' })).body.code).toBe('COVER_REQUIRED');
    await prisma.hostedEvent.update({ where: { id: e.id }, data: { cover_url: 'https://x.test/c.webp' } });
    expect((await request(app).patch(`${API}/manage/${e.id}`).set(admin.auth).send({ status: 'published' })).status).toBe(200);
    expect((await request(app).get(API)).body.upcoming).toHaveLength(1);
    expect((await request(app).patch(`${API}/manage/${e.id}`).set(admin.auth).send({ slug: 'manage' })).body.code).toBe('LINK_TAKEN');
  });

  it('gives an event organizer that one event and nothing else', async () => {
    const admin = await makeUser({ role: 'admin' });
    const helper = await makeUser();
    const mine = await makeEvent();
    const other = await makeEvent();
    expect((await request(app).post(`${API}/manage/${mine.id}/team`).set(admin.auth).send({ email: helper.user.email, role: 'cohost' })).status).toBe(201);
    expect((await request(app).get(`${API}/manage`).set(helper.auth)).body).toMatchObject({ can_create: false, events: [{ id: mine.id }] });
    expect((await request(app).get(`${API}/manage/${mine.id}`).set(helper.auth)).status).toBe(200);
    expect((await request(app).get(`${API}/manage/${other.id}`).set(helper.auth)).status).toBe(404);
    expect((await request(app).post(`${API}/manage`).set(helper.auth).send({ title: 'Mine now', starts_at: at(5).toISOString() })).status).toBe(403);
    expect((await request(app).delete(`${API}/manage/${mine.id}`).set(helper.auth)).status).toBe(403);
    expect((await request(app).get('/api/v1/admin/users').set(helper.auth)).status).toBe(403);
    // People from other events are not theirs to email.
    expect((await request(app).get(`${API}/manage/${mine.id}/emails/audience?audience=past`).set(helper.auth)).status).toBe(403);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: helper.user.id } })).role).toBe('member');
    await request(app).delete(`${API}/manage/${mine.id}/team/${helper.user.id}`).set(admin.auth);
    expect((await request(app).get(`${API}/manage/${mine.id}`).set(helper.auth)).status).toBe(404);
  });

  it('shows door staff names but no contact details, and nothing to edit', async () => {
    const door = await makeUser();
    const e = await makeEvent();
    await prisma.eventOrganizer.create({ data: { event_id: e.id, user_id: door.user.id, role: 'checkin' } });
    await register(e.slug, teen('ada'));
    const { body } = await request(app).get(`${API}/manage/${e.id}/guests`).set(door.auth);
    expect(body.guests[0].full_name).toBe('Guest ada');
    expect(JSON.stringify(body)).not.toMatch(/@example\.com|Mama/);
    expect((await request(app).get(`${API}/manage/${e.id}/documents`).set(door.auth)).status).toBe(403);
    expect((await request(app).patch(`${API}/manage/${e.id}`).set(door.auth).send({ title: 'Hacked it' })).status).toBe(403);
  });
});

describe('registration', () => {
  it('holds new entrants on the waitlist until an organizer accepts them, with status emails', async () => {
    const admin = await makeUser({ role: 'admin' });
    const e = await makeEvent({ kind: 'challenge', submission_deadline: at(300), challenge_brief: 'Build a prototype', launch_prompt: 'Include a clock', capacity: 1, waitlist_all: true, waitlist_enabled: false });
    expect((await request(app).get(`${API}/${e.slug}`)).body.waitlist_all).toBe(true);
    expect((await register(e.slug, adult('a'))).body.status).toBe('waitlisted');
    expect((await register(e.slug, adult('b'))).body.status).toBe('waitlisted');
    const a = await guest('a@example.com');
    const b = await guest('b@example.com');
    expect((await mailTo(a.email))[0]!.subject).toMatch(/waitlist/);
    const change = (id: string, status: string) => request(app).patch(`${API}/manage/${e.id}/guests`).set(admin.auth).send({ ids: [id], status });
    expect((await change(a.id, 'approved')).status).toBe(200);
    expect((await change(b.id, 'approved')).body.code).toBe('EVENT_FULL');
    expect((await change(a.id, 'waitlisted')).status).toBe(200);
    expect((await guest(a.email)).status).toBe('waitlisted');
    expect((await guest(b.email)).status).toBe('waitlisted');
    expect((await change(b.id, 'declined')).status).toBe(200);
    expect((await mailTo(b.email)).at(-1)!.subject).toMatch(/request/);
    expect((await mailTo(a.email)).at(-1)!.subject).toMatch(/waitlist/);
    expect((await register(e.slug, adult('b'))).body.status).toBe('declined');
    expect((await request(app).patch(`${API}/manage/${e.id}`).set(admin.auth).send({ waitlist_all: false, approval_required: true })).status).toBe(200);
    expect((await register(e.slug, adult('c'))).body.status).toBe('pending');
  });
  it('lets organizers choose waitlist or closed once capacity is reached', async () => {
    const closed = await makeEvent({ capacity: 1, waitlist_enabled: false });
    expect((await register(closed.slug, adult('first'))).body.status).toBe('approved');
    expect((await register(closed.slug, adult('second'))).body.code).toBe('EVENT_FULL');
    const open = await makeEvent({ capacity: 1, waitlist_enabled: true });
    expect((await register(open.slug, adult('third'))).body.status).toBe('approved');
    expect((await register(open.slug, adult('fourth'))).body.status).toBe('waitlisted');
  });
  it('needs a guardian for a minor, and hides names and the venue from the public', async () => {
    const e = await makeEvent();
    expect((await register(e.slug, adult('a', { is_minor: true }))).status).toBe(400);
    expect((await register(e.slug, teen('a', { guardian_email: 'a@example.com' }))).status).toBe(400);
    await register(e.slug, teen('a', { full_name: 'Ada Obi' }));
    await register(e.slug, teen('b', { full_name: 'Bola Ade', show_name: true }));
    const { body } = await request(app).get(`${API}/${e.slug}`);
    expect(body).toMatchObject({ going: 2, faces: ['Bola A.'], location: null, location_hidden: true });
    expect(JSON.stringify(body)).not.toMatch(/Ada|Secret|@example/);
    await prisma.hostedEvent.update({ where: { id: e.id }, data: { show_guests: false } });
    expect((await request(app).get(`${API}/${e.slug}`)).body).toMatchObject({ going: null, faces: [] });
  });

  it('answers the same for a new and a known address, and emails the ticket only once an hour', async () => {
    const e = await makeEvent();
    const first = await register(e.slug, adult('a'));
    const again = await register(e.slug, adult('a', { full_name: 'Someone Else' }));
    await register(e.slug, adult('a'));
    expect([again.status, again.body]).toEqual([first.status, first.body]);
    expect((await guest('a@example.com')).full_name).toBe('Guest a');
    expect(await mailTo('a@example.com')).toHaveLength(2);
  });

  it('holds capacity under a rush, then promotes from the waitlist in order', async () => {
    const e = await makeEvent({ capacity: 2 });
    await Promise.all(['a', 'b', 'c', 'd'].map((n) => register(e.slug, adult(n))));
    expect(await prisma.eventGuest.count({ where: { status: 'approved' } })).toBe(2);
    const next = await prisma.eventGuest.findFirstOrThrow({ where: { status: 'waitlisted' }, orderBy: { created_at: 'asc' } });
    const leaving = await prisma.eventGuest.findFirstOrThrow({ where: { status: 'approved' } });
    expect((await request(app).post(`${API}/ticket/${makeToken('ticket', leaving.id)}/reply`).send({ going: false })).body.status).toBe('cancelled');
    expect((await guest(next.email)).status).toBe('approved');
    expect((await mailTo(next.email)).at(-1)!.subject).toMatch(/You're in/);
  });

  it('checks answers and refuses a made-up ticket link', async () => {
    const e = await makeEvent({ questions: [{ id: 'size', label: 'T-shirt size', type: 'select', required: true, options: ['S', 'M'] }] });
    expect((await register(e.slug, adult('a'))).body.code).toBe('ANSWER_REQUIRED');
    expect((await register(e.slug, adult('a', { answers: { size: 'XL' } }))).body.code).toBe('ANSWER_INVALID');
    expect((await register(e.slug, adult('a', { answers: { size: 'M', other: 'x' } }))).status).toBe(202);
    const g = await guest('a@example.com');
    expect(g.answers).toEqual({ size: 'M' });
    expect((await request(app).get(`${API}/ticket/${makeToken('ticket', g.id)}`)).body).toMatchObject({ guest: { code: g.code }, event: { location: '12 Secret Road' } });
    expect((await request(app).get(`${API}/ticket/${g.id}_${'0'.repeat(40)}`)).status).toBe(404);
    expect((await request(app).get(`${API}/ticket/${makeToken('sign', g.id)}`)).status).toBe(404);
  });
});

describe('event audience', () => {
  it('enforces Teenovator email eligibility without skipping capacity, waitlist or approval', async () => {
    const admin = await makeUser({ role: 'admin' });
    const first = await makeUser();
    const second = await makeUser({ membership_status: 'onboarding' });
    const inactive = await makeUser({ membership_status: 'inactive' });
    const unverified = await makeUser({ email_verified: false });
    const e = await makeEvent({ audience: 'teenovators', capacity: 1 });
    const visible = await request(app).get(`${API}/${e.slug}`);
    expect(visible.body.audience).toBe('teenovators');
    expect((await register(e.slug, adult('stranger'))).body.code).toBe('TEENOVATORS_ONLY');
    expect((await register(e.slug, adult('inactive', { email: inactive.user.email }))).status).toBe(403);
    expect((await register(e.slug, adult('unverified', { email: unverified.user.email }))).status).toBe(403);
    expect((await register(e.slug, adult('first', { email: first.user.email.toUpperCase() }))).body.status).toBe('approved');
    expect((await register(e.slug, adult('second', { email: second.user.email }))).body.status).toBe('waitlisted');
    expect((await prisma.eventGuest.count({ where: { event_id: e.id } }))).toBe(2);
    const list = await request(app).get(`${API}/manage/${e.id}/guests`).set(admin.auth);
    expect(list.body.guests.every((g: { is_teenovator: boolean }) => g.is_teenovator)).toBe(true);
    expect((await request(app).post(`${API}/manage/${e.id}/guests`).set(admin.auth).send({ ...adult('stranger'), status: 'approved' })).body.code).toBe('TEENOVATORS_ONLY');
    const approval = await makeEvent({ audience: 'teenovators', approval_required: true });
    expect((await register(approval.slug, adult('first', { email: first.user.email }))).body.status).toBe('pending');
  });

  it('marks verified members at global events and lets other people register', async () => {
    const admin = await makeUser({ role: 'admin' });
    const member = await makeUser();
    const e = await makeEvent();
    expect((await request(app).get(`${API}/${e.slug}`)).body.audience).toBe('global');
    await register(e.slug, adult('member', { email: member.user.email }));
    await register(e.slug, adult('visitor'));
    const { body } = await request(app).get(`${API}/manage/${e.id}/guests`).set(admin.auth);
    expect(body.guests.find((g: { email: string }) => g.email === member.user.email).is_teenovator).toBe(true);
    expect(body.guests.find((g: { email: string }) => g.email === 'visitor@example.com').is_teenovator).toBe(false);
    expect((await request(app).patch(`${API}/manage/${e.id}`).set(admin.auth).send({ audience: 'teenovators' })).body.code).toBe('OUTSIDE_GUESTS');
    expect((await request(app).post(`${API}/manage/${e.id}/guests`).set(admin.auth).send({ ...adult('outside'), status: 'approved' })).status).toBe(201);
  });
});

describe('challenges', () => {
  it('requires staff confirmation, keeps the launch and preserves the original ticket', async () => {
    const admin = await makeUser({ role: 'admin' });
    const e = await makeEvent({ starts_at: at(-1), ends_at: at(2) });
    await register(e.slug, adult('live'));
    const g = await guest('live@example.com');
    const data = { kind: 'challenge', challenge_brief: 'Build something', launch_prompt: 'Use a clock', submission_deadline: at(2) };
    const patch = (extra: object) => request(app).patch(`${API}/manage/${e.id}`).set(admin.auth).send({ ...data, ...extra });
    expect((await patch({})).body.code).toBe('ALREADY_STARTED');
    expect((await patch({ confirm_live_conversion: true, starts_at: at(1) })).body.code).toBe('INVALID_CONVERSION');
    expect((await patch({ confirm_live_conversion: true, audience: 'teenovators' })).body.code).toBe('OUTSIDE_GUESTS');
    expect((await patch({ confirm_live_conversion: true })).status).toBe(200);
    for (const change of [{ challenge_brief: null }, { launch_locked: true, launch_prompt: null }, { submission_deadline: null }]) {
      const result = await request(app).patch(`${API}/manage/${e.id}`).set(admin.auth).send(change);
      expect(result.body.code).toBe('CHALLENGE_INCOMPLETE');
    }
    const url = `${API}/ticket/${makeToken('ticket', g.id)}`;
    expect((await request(app).post(`${url}/start`)).status).toBe(200);
    expect((await request(app).get(url)).body.challenge.launch_prompt).toBe('Use a clock');
  });

  it('keeps the ticket but closes private challenge access when membership lapses', async () => {
    const member = await makeUser();
    const link = 'https://example.com/submit';
    const e = await makeEvent({ kind: 'challenge', audience: 'teenovators', launch_locked: false, submission_mode: 'external', submission_link: link, submission_deadline: at(4), starts_at: at(1) });
    await register(e.slug, adult('entrant', { email: member.user.email }));
    const g = await guest(member.user.email);
    const url = `${API}/ticket/${makeToken('ticket', g.id)}`;
    expect((await request(app).get(url)).body.event.submission_link).toBe(link);
    await prisma.user.update({ where: { id: member.user.id }, data: { membership_status: 'inactive' } });
    const ticket = (await request(app).get(url)).body;
    expect(ticket.guest.status).toBe('approved');
    expect(ticket.event.submission_link).toBeNull();
    expect(ticket.challenge).toBeNull();
  });

  const entry = { title: 'My project', description: 'A thoughtful project built for the challenge.', project_url: 'https://example.com/project', proof: 'I used the release prompt in the demo.', teammates: [] };

  it('keeps a locked prompt private until launch and accepts edits only before the deadline', async () => {
    const e = await makeEvent({ kind: 'challenge', starts_at: at(1), submission_deadline: at(2), challenge_brief: 'Make a tool', launch_prompt: 'Use a yellow clock', launch_locked: true });
    await register(e.slug, adult('maker'));
    const g = await guest('maker@example.com');
    const url = `${API}/ticket/${makeToken('ticket', g.id)}`;
    expect(JSON.stringify((await request(app).get(`${API}/${e.slug}`)).body)).not.toContain('yellow clock');
    expect(JSON.stringify((await request(app).get(url)).body)).not.toContain('yellow clock');
    expect((await request(app).post(`${url}/start`)).body.code).toBe('NOT_STARTED');
    expect((await request(app).put(`${url}/submission`).send(entry)).body.code).toBe('NOT_STARTED');
    await prisma.hostedEvent.update({ where: { id: e.id }, data: { starts_at: at(-1) } });
    const started = await request(app).post(`${url}/start`);
    expect(started.status).toBe(200);
    expect((await request(app).get(url)).body.challenge.launch_prompt).toBe('Use a yellow clock');
    expect((await request(app).put(`${url}/submission`).send({ ...entry, launch_code: 'fake' })).body.code).toBe('LAUNCH_CODE_REQUIRED');
    expect((await request(app).put(`${url}/submission`).send({ ...entry, launch_code: started.body.launch_code })).status).toBe(200);
    expect((await request(app).put(`${url}/submission`).send({ ...entry, title: 'Improved project', launch_code: started.body.launch_code })).body.submission.title).toBe('Improved project');
    await prisma.hostedEvent.update({ where: { id: e.id }, data: { submission_deadline: at(-0.1) } });
    expect((await request(app).put(`${url}/submission`).send({ ...entry, launch_code: started.body.launch_code })).body.code).toBe('DEADLINE_PASSED');
  });

  it('lets approved entrants submit earlier work when unlocked, while keeping approval and team eligibility', async () => {
    const e = await makeEvent({ kind: 'challenge', starts_at: at(10), submission_deadline: at(11), challenge_brief: 'Make a tool', launch_locked: false, audience: 'teenovators', max_team_size: 2, require_repo: true, allow_resubmission: false, approval_required: true });
    const admin = await makeUser({ role: 'admin' });
    const captain = await makeUser();
    const teammate = await makeUser();
    expect((await register(e.slug, adult('captain', { email: captain.user.email }))).body.status).toBe('pending');
    const g = await guest(captain.user.email);
    const url = `${API}/ticket/${makeToken('ticket', g.id)}`;
    expect((await request(app).put(`${url}/submission`).send(entry)).body.code).toBe('NOT_APPROVED');
    await request(app).patch(`${API}/manage/${e.id}/guests`).set(admin.auth).send({ ids: [g.id], status: 'approved' });
    expect((await request(app).put(`${url}/submission`).send(entry)).body.code).toBe('REPO_REQUIRED');
    const body = { ...entry, repo_url: 'https://example.com/source', teammates: [teammate.user.email] };
    expect((await request(app).put(`${url}/submission`).send(body)).body.code).toBe('TEAM_NOT_APPROVED');
    await register(e.slug, adult('teammate', { email: teammate.user.email }));
    const teammateGuest = await guest(teammate.user.email);
    await request(app).patch(`${API}/manage/${e.id}/guests`).set(admin.auth).send({ ids: [teammateGuest.id], status: 'approved' });
    expect((await request(app).put(`${url}/submission`).send(body)).status).toBe(200);
    expect((await request(app).put(`${url}/submission`).send(body)).body.code).toBe('ALREADY_SUBMITTED');
    const list = await request(app).get(`${API}/manage/${e.id}/submissions`).set(admin.auth);
    expect(list.body.submissions[0].team_members[0].is_teenovator).toBe(true);
  });
});

describe('tickets in email', () => {
  it('carry a working QR code and calendar links, and stop when the place is given up', async () => {
    const e = await makeEvent({ title: 'Build, Day; one' });
    await register(e.slug, adult('a'));
    const g = await guest('a@example.com');
    const html = (await mailTo('a@example.com'))[0]!.html;
    const link = `${API}/ticket/${makeToken('ticket', g.id)}`;
    expect(html).toContain(`${link}/qr.png`);
    expect(html).toContain(g.code);
    expect(html).toContain('calendar.google.com');
    const qr = await request(app).get(`${link}/qr.png`);
    expect(qr.headers).toMatchObject({ 'content-type': 'image/png', 'cross-origin-resource-policy': 'cross-origin' });
    expect((await sharp(qr.body as Buffer).metadata()).width).toBe(600);
    const mine = await request(app).get(`${link}/event.ics`);
    expect(mine.text).toContain('SUMMARY:Build\\, Day\\; one');
    expect(mine.text).toContain('LOCATION:12 Secret Road');
    expect(mine.text.split('\r\n').every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
    // The public file must not give away a hidden address.
    expect((await request(app).get(`${API}/${e.slug}/event.ics`)).text).not.toContain('Secret');
    await request(app).post(`${link}/reply`).send({ going: false });
    expect((await request(app).get(`${link}/qr.png`)).status).toBe(404);
    expect((await mailTo('a@example.com')).at(-1)!.html).not.toContain('qr.png');
  });
});

describe('documents', () => {
  it('sends to the parent, seals a signed PDF, and only then lets the guest straight in', async () => {
    const admin = await makeUser({ role: 'admin' });
    const door = await makeUser();
    const e = await makeEvent();
    await prisma.eventOrganizer.create({ data: { event_id: e.id, user_id: door.user.id, role: 'checkin' } });
    await register(e.slug, teen('ada'));
    const docId = await releaseDoc(admin.auth, e.id);
    // Someone who registers after the document went out gets it too.
    await register(e.slug, adult('late'));
    expect(await prisma.eventSignature.count()).toBe(2);
    const s = await prisma.eventSignature.findFirstOrThrow({ where: { signer_email: 'parent-ada@example.com' } });
    expect((await mailTo('parent-ada@example.com'))[0]!.html).toContain(makeToken('sign', s.id));

    // Not signed: the door cannot wave them through, an organizer can.
    const g = await guest('ada@example.com');
    const scan = (auth: Auth, extra = {}) => request(app).post(`${API}/manage/${e.id}/check-in`).set(auth).send({ code: g.code, ...extra });
    expect((await scan(door.auth)).body).toMatchObject({ result: 'unsigned', can_override: false });
    expect((await scan(door.auth, { override: true })).status).toBe(403);

    const link = `${API}/sign/${makeToken('sign', s.id)}`;
    expect((await request(app).get(link)).body).toMatchObject({ status: 'viewed', guest_name: 'Guest ada', for_self: false });
    const good = { name: 'Bísí Ọláwálé', consent: true, signature: await png(), initials: await png(), values: { t1: 'None', d1: '1 Jan 1999' } };
    expect((await request(app).post(link).send({ ...good, consent: false })).status).toBe(400);
    expect((await request(app).post(link).send({ ...good, values: {} })).body.code).toBe('FIELD_REQUIRED');
    expect((await request(app).post(link).send({ ...good, initials: undefined })).body.code).toBe('FIELD_REQUIRED');
    expect((await request(app).post(link).send(good)).status).toBe(200);

    const done = await prisma.eventSignature.findUniqueOrThrow({ where: { id: s.id } });
    expect(done).toMatchObject({ status: 'signed', signed_name: 'Bísí Ọláwálé' });
    expect((await PDFDocument.load(done.signed_file!)).getPageCount()).toBe(3); // two pages and the certificate
    const mine = await request(app).get(`${API}/manage/${e.id}/signatures/${s.id}/file`).set(admin.auth);
    expect(mine.headers['content-type']).toBe('application/pdf');

    // Signing again changes nothing, and a sent document is frozen.
    await request(app).post(link).send({ ...good, name: 'Somebody Else' });
    expect((await prisma.eventSignature.findUniqueOrThrow({ where: { id: s.id } })).signed_name).toBe('Bísí Ọláwálé');
    expect((await request(app).patch(`${API}/manage/${e.id}/documents/${docId}`).set(admin.auth).send({ fields: [] })).body.code).toBe('DOCUMENT_SENT');
    expect((await request(app).delete(`${API}/manage/${e.id}/documents/${docId}`).set(admin.auth)).body.code).toBe('HAS_SIGNATURES');

    expect((await scan(door.auth)).body.result).toBe('in');
    expect((await scan(door.auth)).body.result).toBe('already');
  });

  it('moves an unsigned form when a parent email is corrected, and kills the old link', async () => {
    const admin = await makeUser({ role: 'admin' });
    const e = await makeEvent();
    await register(e.slug, teen('ada'));
    await releaseDoc(admin.auth, e.id);
    const old = await prisma.eventSignature.findFirstOrThrow();
    const g = await guest('ada@example.com');
    const fix = await request(app).patch(`${API}/manage/${e.id}/guests/${g.id}`).set(admin.auth).send(teen('ada', { guardian_email: 'right@example.com' }));
    expect(fix.status).toBe(200);
    expect((await request(app).get(`${API}/sign/${makeToken('sign', old.id)}`)).status).toBe(404);
    expect(await mailTo('right@example.com')).toHaveLength(1);
  });
});

describe('email', () => {
  it('stops at the daily limit, retries failures, and never sends one email twice', async () => {
    const admin = await makeUser({ role: 'admin' });
    const e = await makeEvent();
    for (const n of ['a', 'b', 'c']) await register(e.slug, adult(n));
    const sent: string[] = [];
    const ok = async (m: { to: string }) => { sent.push(m.to); };
    expect(await drainMail(new Date(), 2, ok)).toBe(2);
    expect(await drainMail(new Date(), 2, ok)).toBe(0);
    expect(await drainMail(new Date(Date.now() + 25 * HOUR), 2, ok)).toBe(1);
    expect(sent.sort()).toEqual(['a@example.com', 'b@example.com', 'c@example.com']);

    await register(e.slug, adult('d'));
    for (let i = 0; i < 4; i++) await drainMail(new Date(), 100, async () => { throw new Error('down'); });
    expect((await mailTo('d@example.com'))[0]!.status).toBe('failed');
    expect((await request(app).post(`${API}/manage/${e.id}/emails/retry`).set(admin.auth)).body.retried).toBe(1);
    expect(await drainMail(new Date(), 100, ok)).toBe(1);
  });

  it('repeats on schedule until the event, filling in names', async () => {
    const admin = await makeUser({ role: 'admin' });
    const e = await makeEvent({ starts_at: at(24 * 5) });
    await register(e.slug, adult('a', { full_name: 'Ada Obi' }));
    const post = (b: object) => request(app).post(`${API}/manage/${e.id}/emails`).set(admin.auth).send(b);
    expect((await post({ audience: 'approved', subject: 'Hello {name}', body: 'See you at {event}', repeat_days: 2 })).status).toBe(201);
    const count = () => prisma.eventMail.count({ where: { subject: 'Hello Ada' } });
    expect(await count()).toBe(1);
    await runCampaigns();
    expect(await count()).toBe(1);
    await runCampaigns(at(24 * 2 + 1));
    await runCampaigns(at(24 * 4 + 1));
    await runCampaigns(at(24 * 9));
    expect(await count()).toBe(3);
    expect((await prisma.eventCampaign.findFirstOrThrow()).status).toBe('done');
    // A test goes to the writer alone.
    expect((await post({ audience: 'approved', subject: 'Draft', body: 'Checking', test: true })).body.to).toBe(admin.user.email);
    expect(await prisma.eventMail.count({ where: { subject: '[Test] Draft' } })).toBe(1);
  });

  it('writes to people who came before, except those who unsubscribed', async () => {
    const admin = await makeUser({ role: 'admin' });
    const old = await makeEvent({ starts_at: at(-500) });
    const next = await makeEvent();
    const row = async (n: string, came: boolean) => prisma.eventPerson.create({ data: { email: `${n}@example.com`, full_name: n } }).then(() => prisma.eventGuest.create({ data: { event_id: old.id, full_name: n, email: `${n}@example.com`, status: 'approved', code: n, checked_in_at: came ? at(-499) : null } }));
    await Promise.all([row('came', true), row('noshow', false), row('quit', true)]);
    const stop = stopUrl('quit@example.com').split('/').at(-1)!;
    expect(stop).not.toContain('.');
    expect((await request(app).post(`${API}/stop/${stop}`)).status).toBe(200);
    expect((await request(app).get(`${API}/manage/${next.id}/emails/audience?audience=past`).set(admin.auth)).body.count).toBe(1);
    await request(app).post(`${API}/manage/${next.id}/emails`).set(admin.auth).send({ audience: 'past', subject: 'We are back', body: 'Come again' });
    const mail = await prisma.eventMail.findMany({ where: { subject: 'We are back' } });
    expect(mail.map((m) => m.to)).toEqual(['came@example.com']);
    expect(mail[0]!.html).toContain('/stop/');
  });

  it('reminds a day and an hour ahead, chases signatures, and asks for feedback after', async () => {
    const admin = await makeUser({ role: 'admin' });
    const e = await makeEvent({ starts_at: at(24 * 10) });
    await register(e.slug, teen('ada'));
    await releaseDoc(admin.auth, e.id);
    const subjects = async (to: string) => (await mailTo(to)).map((m) => m.subject);
    await runEventReminders(at(24 * 4));
    await runEventReminders(at(24 * 4 + 1));
    expect((await subjects('parent-ada@example.com')).filter((s) => s.startsWith('Reminder'))).toHaveLength(1);
    await runEventReminders(at(24 * 9 + 2));
    await runEventReminders(at(24 * 9 + 3));
    await runEventReminders(at(24 * 10 - 0.5));
    await runEventReminders(at(24 * 10 + 5));
    await runEventReminders(at(24 * 10 + 6));
    expect((await subjects('ada@example.com')).slice(1)).toEqual(['Coming up: Build Day', 'Starting soon: Build Day', 'How was Build Day?']);
  });

  it('tells guests when the plan changes or is cancelled', async () => {
    const admin = await makeUser({ role: 'admin' });
    const e = await makeEvent();
    await register(e.slug, teen('ada'));
    const patch = (b: object) => request(app).patch(`${API}/manage/${e.id}`).set(admin.auth).send(b);
    await patch({ description: 'New words', notify: true });
    await patch({ location: 'New Hall', notify: true });
    await patch({ status: 'cancelled' });
    expect((await mailTo('ada@example.com')).map((m) => m.subject).slice(1)).toEqual(['Updated: Build Day', 'Cancelled: Build Day']);
    expect((await mailTo('parent-ada@example.com')).map((m) => m.subject)).toEqual(['Cancelled: Build Day']);
    expect((await register(e.slug, adult('z'))).status).toBe(409);
  });
});

describe('questions', () => {
  const questions = [
    { id: 'size', label: 'Size', type: 'select', required: true, options: ['S', 'M'] },
    { id: 'days', label: 'Days', type: 'multi', required: false, options: ['Fri', 'Sat', 'Sun'] },
    { id: 'tel', label: 'Phone', type: 'phone', required: false },
    { id: 'site', label: 'Project', type: 'link', required: false },
  ];

  it('are set by the organizer and checked by kind', async () => {
    const admin = await makeUser({ role: 'admin' });
    const e = await makeEvent();
    const save = (qs: unknown) => request(app).patch(`${API}/manage/${e.id}`).set(admin.auth).send({ questions: qs });
    expect((await save([{ id: 'x', label: 'Pick', type: 'multi', required: false, options: ['Only one'] }])).status).toBe(400);
    expect((await save([questions[0], questions[0]])).status).toBe(400);
    expect((await save(questions)).status).toBe(200);
    expect((await request(app).get(`${API}/${e.slug}`)).body.questions).toHaveLength(4);
    const tryWith = (answers: object) => register(e.slug, adult('a', { answers }));
    expect((await tryWith({})).body.code).toBe('ANSWER_REQUIRED');
    for (const wrong of [{ days: 'Fri\nMon' }, { tel: 'call me' }, { site: 'javascript:alert(1)' }]) expect((await tryWith({ size: 'S', ...wrong })).body.code).toBe('ANSWER_INVALID');
    expect((await tryWith({ size: 'S', days: 'Sat\nFri\nSat', tel: '+234 801 234 5678', site: 'github.com/ada' })).status).toBe(202);
    expect((await guest('a@example.com')).answers).toEqual({ size: 'S', days: 'Sat\nFri', tel: '+234 801 234 5678', site: 'https://github.com/ada' });
  });

  it('are asked of invited guests when they accept', async () => {
    const admin = await makeUser({ role: 'admin' });
    const e = await makeEvent({ questions });
    await request(app).post(`${API}/manage/${e.id}/guests`).set(admin.auth).send(adult('inv', { status: 'invited' }));
    const link = `${API}/ticket/${makeToken('ticket', (await guest('inv@example.com')).id)}`;
    expect((await request(app).get(link)).body.questions).toHaveLength(4);
    expect((await request(app).post(`${link}/reply`).send({ going: true })).body.code).toBe('ANSWER_REQUIRED');
    expect((await request(app).post(`${link}/reply`).send({ going: true, answers: { size: 'M' } })).body.status).toBe('approved');
    expect((await guest('inv@example.com')).answers).toEqual({ size: 'M' });
  });
});

describe('people', () => {
  it('are kept after their event is deleted, and can be messaged unless they opted out', async () => {
    const admin = await makeUser({ role: 'admin' });
    const helper = await makeUser();
    const e = await makeEvent();
    await prisma.eventOrganizer.create({ data: { event_id: e.id, user_id: helper.user.id } });
    for (const n of ['came', 'missed', 'quit']) await register(e.slug, adult(n));
    await request(app).post(`${API}/manage/${e.id}/check-in`).set(admin.auth).send({ guest_id: (await guest('came@example.com')).id });
    const list = async () => (await request(app).get(`${API}/manage/people`).set(admin.auth)).body.people as { email: string; visits: number; events: number }[];
    const one = async (n: string) => (await list()).find((p) => p.email === `${n}@example.com`);
    expect(await one('came')).toMatchObject({ visits: 1, events: 1 });
    expect((await request(app).delete(`${API}/manage/${e.id}`).set(admin.auth)).status).toBe(200);
    expect((await request(app).get(`${API}/${e.slug}`)).status).toBe(404);
    expect(await one('came')).toMatchObject({ visits: 1, events: 1 });
    expect(await one('missed')).toMatchObject({ visits: 0 });

    await prisma.eventOptOut.create({ data: { email: 'quit@example.com' } });
    const say = (b: object) => request(app).post(`${API}/manage/people/message`).set(admin.auth).send({ subject: 'Hi {name}', body: 'Come again soon', ...b });
    expect((await say({ emails: ['came@example.com', 'quit@example.com', 'stranger@example.com'] })).body).toMatchObject({ sent: 1, skipped: 2 });
    const [mail] = await prisma.eventMail.findMany({ where: { event_id: null } });
    expect(mail).toMatchObject({ to: 'came@example.com', subject: 'Hi Guest' });
    expect(mail!.html).toContain('/stop/');
    expect((await say({ test: true, test_to: 'someone@example.com' })).body.to).toBe('someone@example.com');

    // An event organizer has no business with people from other events.
    expect((await request(app).get(`${API}/manage/people`).set(helper.auth)).status).toBe(403);
    expect((await request(app).delete(`${API}/manage/people/came@example.com`).set(admin.auth)).status).toBe(200);
    expect(await one('came')).toBeUndefined();
  });
});

describe('program operations',()=>{
  it('serializes reservations and keeps the roster private',async()=>{
    const admin=await makeUser({role:'admin'});
    const e=await makeEvent();
    const url=API+'/manage/'+e.id+'/program';
    const slot={title:'Help desk',kind:'mentoring',starts_at:at(1),ends_at:at(2),capacity:1};
    const schedule=await request(app).post(url).set(admin.auth).send({action:'schedule',slots:[slot]});
    expect(schedule.status).toBe(200);
    const id=schedule.body.slots[0].id;
    const paths=await Promise.all(['one','two'].map(async name=>{
      await register(e.slug,adult(name));
      return API+'/ticket/'+makeToken('ticket',(await guest(name+'@example.com')).id)+'/program';
    }));
    const reserve=(path:string,join=true)=>request(app).post(path).send({action:'book',id,join});
    const responses=await Promise.all(paths.map(p=>reserve(p)));
    expect(responses.map(r=>r.status).sort()).toEqual([200,409]);
    const winner=responses.findIndex(r=>r.status===200);
    expect(responses[winner].body.slots[0].bookings).toBeUndefined();
    expect((await reserve(paths[winner])).status).toBe(200);
    expect((await request(app).post(url).set(admin.auth).send({action:'remove',id})).status).toBe(409);
    await reserve(paths[winner],false);
    expect((await reserve(paths[1-winner])).status).toBe(200);
  });
  it('keeps mentoring separate from scoring and locks each submission version', async()=>{
    const admin=await makeUser({role:'admin'});
    const other=await makeUser({role:'admin'});
    const e=await makeEvent({kind:'challenge',starts_at:at(-1),submission_deadline:at(5),launch_locked:false});
    await register(e.slug,adult('builder'));
    const g=await guest('builder@example.com');
    const url=API+'/ticket/'+makeToken('ticket',g.id)+'/program';
    const manage=API+'/manage/'+e.id+'/program';
    const body={action:'journal',attempt:'First demo',turning_point:'',fallback:'',help:'Design',version:null};
    const saved=await request(app).post(url).send(body);
    expect(saved.status).toBe(200);
    expect((await request(app).post(url).send(body)).status).toBe(409);
    expect((await request(app).post(manage).set(admin.auth).send({action:'respond',id:g.id,version:saved.body.journal.updated_at,reply:'Try less text.'})).status).toBe(200);
    const entry=await prisma.challengeSubmission.create({data:{event_id:e.id,guest_id:g.id,title:'Test',description:'Test entry',proof:'Notes',project_url:'https://example.org',teammates:[]}});
    const vote={action:'vote',id:entry.id,version:entry.updated_at,ratings:[5,4,3]};
    const cast=(auth:Auth)=>request(app).post(manage).set(auth).send(vote);
    expect((await cast(admin.auth)).status).toBe(409);
    expect((await cast(other.auth)).status).toBe(200);
    expect((await cast(other.auth)).status).toBe(409);
    expect((await request(app).get(manage).set(admin.auth)).body.entries[0].ratings).toEqual([]);
    await prisma.challengeSubmission.update({where:{id:entry.id},data:{title:'Edited'}});
    expect((await request(app).get(manage).set(other.auth)).body.entries[0].mine).toBeNull();
  });
});

it('publishes only listed global dates without venue or ticket details',async()=>{
  await makeEvent({listed:true,title:'Public date'});
  await makeEvent({listed:false,title:'Secret date'});
  await makeEvent({listed:true,audience:'teenovators',title:'Private date'});
  const feed=await request(app).get(API+'/calendar/public.ics');
  expect(feed.status).toBe(200);
  expect(feed.text).toContain('SUMMARY:Public date');
  expect(feed.text).not.toMatch(/Private date|Secret date|Secret Road|ticket\//);
  expect(feed.text).toContain('END:VEVENT');
});
