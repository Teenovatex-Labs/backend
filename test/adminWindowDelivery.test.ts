import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { prisma } from '../src/db.js';
import { checkInvitation } from '../src/lib/invitations.js';
import { makeUser } from './factories.js';
import { resetDb } from './helpers.js';

const mail = vi.hoisted(() => ({ accepted: [] as string[], fail: false }));
vi.mock('../src/lib/admissionsEmail.js', () => ({
  sendAcceptance: async (_email: string, token: string) => { if (mail.fail) throw new Error('mail unavailable'); mail.accepted.push(token); },
  sendDecline: async () => {}, sendWaitlisted: async () => {},
  sendApplicationLink: async () => {}, sendApplicationReceived: async () => {}, sendApplicationReminderOpen: async () => {},
  sendClarificationRequest: async () => {}, sendInterviewInvite: async () => {}, sendWaitlistOffer: async () => {},
}));

beforeEach(async () => { await resetDb(); mail.accepted.length = 0; mail.fail = false; });
afterAll(() => prisma.$disconnect());

const DAY = 86_400_000;
const makeWindow = () => prisma.applicationWindow.create({ data: {
  opens_at: new Date(Date.now() - DAY), closes_at: new Date(Date.now() + DAY),
  decisions_publish_at: new Date(Date.now() + 2 * DAY), form_version: 'v1',
} });
const makeAccepted = (windowId: string, n: number) => prisma.application.create({ data: {
  window_id: windowId, reference: `TX-2026-${String(n).padStart(5, '0')}`, status: 'accepted',
  email: `app${n}@example.com`, full_name: `Applicant ${n}`, birth_date: new Date('2008-01-01'),
  country: 'Nigeria', city: 'Lagos', whatsapp: '+2348000000000', education_level: 'secondary',
  interests: [], current_skills: [], learning_goals: [], submitted_at: new Date(),
} });

describe('window management', () => {
  it('edits a started window, then archives it without deleting applicants or invitations', async () => {
    const admin = await makeUser({ role: 'admin' });
    const w = await makeWindow();
    const applicant = await makeAccepted(w.id, 1);
    const nextClose = new Date(Date.now() + 3 * DAY).toISOString();
    const edit = await request(app).patch(`/api/v1/admin/cohorts/${w.id}`).set(admin.auth).send({ closes_at: nextClose, decisions_publish_at: new Date(Date.now() + 4 * DAY).toISOString(), target_size: 30 });
    expect(edit.status).toBe(200);
    expect(edit.body.target_size).toBe(30);
    const archived = await request(app).post(`/api/v1/admin/cohorts/${w.id}/archive`).set(admin.auth);
    expect(archived.body).toMatchObject({ archived: true, retained_applications: 1 });
    expect((await request(app).get('/api/v1/applications/window')).body.state).toBe('closed');
    expect(await prisma.application.findUnique({ where: { id: applicant.id } })).not.toBeNull();
    expect((await request(app).get('/api/v1/admin/admissions-history').set(admin.auth)).body.items[0].archived_at).toBeTruthy();
  });
});

describe('decision delivery', () => {
  it('sends selected decisions now and hides them from the default queue', async () => {
    const admin = await makeUser({ role: 'admin' });
    const w = await makeWindow();
    const first = await makeAccepted(w.id, 1);
    const second = await makeAccepted(w.id, 2);
    const preview = await request(app).post(`/api/v1/admin/applications/${first.id}/email-preview`).set(admin.auth).send({ kind: 'accepted', subject: 'Hi {first_name}', body: 'Welcome, {first_name}!' });
    expect(preview.body.subject).toBe('Hi Applicant');
    expect(preview.body.html).toContain('Welcome, Applicant!');
    const sent = await request(app).post('/api/v1/admin/applications/send-decisions').set(admin.auth).send({ window_id: w.id, ids: [first.id], templates: { accepted: { subject: 'Hi {first_name}', body: 'Welcome!' } } });
    expect(sent.body).toMatchObject({ sent: 1, failed: [], remaining: 0 });
    expect(mail.accepted).toHaveLength(1);
    expect((await prisma.application.findUniqueOrThrow({ where: { id: first.id } })).published_at).not.toBeNull();
    expect((await prisma.application.findUniqueOrThrow({ where: { id: second.id } })).published_at).toBeNull();
    const queue = await request(app).get('/api/v1/admin/applications').set(admin.auth);
    expect(queue.body.items.map((a: { id: string }) => a.id)).toEqual([second.id]);
  });

  it('keeps a failed email pending and lets an admin retry it', async () => {
    const admin = await makeUser({ role: 'admin' });
    const w = await makeWindow();
    const first = await makeAccepted(w.id, 1);
    mail.fail = true;
    const failed = await request(app).post(`/api/v1/admin/applications/${first.id}/send-now`).set(admin.auth).send({});
    expect(failed.body.code).toBe('EMAIL_FAILED');
    expect((await prisma.application.findUniqueOrThrow({ where: { id: first.id } })).published_at).toBeNull();
    expect((await prisma.invitation.findFirstOrThrow()).revoked_at).not.toBeNull();
    mail.fail = false;
    expect((await request(app).post(`/api/v1/admin/applications/${first.id}/send-now`).set(admin.auth).send({})).body.sent).toBe(true);
    expect(mail.accepted).toHaveLength(1);
  });

  it('resends a released acceptance and gives admins a fresh private link', async () => {
    const admin = await makeUser({ role: 'admin' });
    const moderator = await makeUser({ role: 'moderator' });
    const w = await makeWindow();
    const applicant = await makeAccepted(w.id, 3);
    const base = `/api/v1/admin/applications/${applicant.id}`;
    expect((await request(app).post(`${base}/send-now`).set(admin.auth).send({})).status).toBe(200);
    const original = mail.accepted[0];

    expect((await request(app).post(`${base}/signup-link`).set(moderator.auth)).status).toBe(403);
    mail.fail = true;
    const failed = await request(app).post(`${base}/resend-acceptance`).set(admin.auth).send({});
    expect(failed.status).toBe(502);
    expect((await checkInvitation(original, applicant.email)).invite).toBeTruthy();
    mail.fail = false;

    const resent = await request(app).post(`${base}/resend-acceptance`).set(admin.auth).send({});
    expect(resent.status).toBe(200);
    expect(resent.headers['cache-control']).toBe('no-store');
    expect(resent.body.accepted_by_provider).toBe(true);
    expect(resent.body.link).toContain('/signup?invite=');
    expect((await checkInvitation(original, applicant.email)).problem).toBe('INVITE_INVALID');
    expect((await checkInvitation(mail.accepted[1], applicant.email)).invite).toBeTruthy();
    expect((await checkInvitation(mail.accepted[1], 'other@example.com')).problem).toBe('INVITE_EMAIL_MISMATCH');

    const copied = await request(app).post(`${base}/signup-link`).set(admin.auth);
    expect(copied.status).toBe(200);
    expect(copied.body.link).not.toBe(resent.body.link);
    expect((await checkInvitation(mail.accepted[1], applicant.email)).problem).toBe('INVITE_INVALID');
    const token = String(copied.body.link).split('invite=')[1];
    expect((await checkInvitation(token, applicant.email)).invite).toBeTruthy();
  });
});

describe('direct innovator invites', () => {
  it('permits admins but not moderators, and accepts the admin member invitation', async () => {
    const admin = await makeUser({ role: 'admin' });
    const moderator = await makeUser({ role: 'moderator' });
    const url = '/api/v1/admin/cohorts/invite-member';
    expect((await request(app).post(url).set(moderator.auth).send({ email: 'new@example.com', birth_date: '2008-01-01' })).status).toBe(403);
    expect((await request(app).post(url).set(admin.auth).send({ email: 'younger@example.com', birth_date: '2012-01-01' })).status).toBe(409);
    expect((await request(app).post(url).set(admin.auth).send({ email: 'new@example.com', birth_date: '2008-01-01' })).status).toBe(201);
    expect(mail.accepted).toHaveLength(1);
    expect((await checkInvitation(mail.accepted[0], 'new@example.com', undefined, '2008-01-01')).invite?.source).toBe('admin');
    expect((await checkInvitation(mail.accepted[0], 'new@example.com', undefined, '2010-01-01')).problem).toBe('INVITE_BIRTH_DATE');
    expect(await prisma.application.count()).toBe(0);
  });
});
