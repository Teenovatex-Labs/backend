import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { prisma } from '../src/db.js';
import { makeUser } from './factories.js';
import { resetDb } from './helpers.js';

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

type TestClassBody = {
  title: string;
  description: string;
  status?: 'draft' | 'open' | 'closed';
  starts_on?: string;
  ends_on?: string;
};

const classBody = (title = 'Design basics'): TestClassBody => ({
  title,
  description: 'A beginner friendly class',
});

const createClass = async (auth: { Authorization: string }, body: TestClassBody = classBody()) =>
  request(app).post('/api/v1/tutor/classes').set(auth).send(body);

const sessionBody = (extra: Record<string, unknown> = {}) => ({
  starts_at: new Date(Date.now() + 60 * 60_000).toISOString(),
  ends_at: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
  ...extra,
});

describe('tutor classes', () => {
  it('allows tutors and admins to manage, moderators to read, and rejects other roles', async () => {
    const tutor = await makeUser({ role: 'tutor' });
    const admin = await makeUser({ role: 'admin' });
    const moderator = await makeUser({ role: 'moderator' });
    const member = await makeUser();
    const partner = await makeUser({ role: 'partner' });
    const suspendedTutor = await makeUser({ role: 'tutor', suspended_until: new Date(Date.now() + 60_000) });

    expect((await createClass(tutor.auth)).status).toBe(201);
    expect((await createClass(admin.auth)).status).toBe(201);
    expect((await createClass(moderator.auth)).status).toBe(403);
    expect((await createClass(member.auth)).status).toBe(403);
    expect((await createClass(partner.auth)).status).toBe(403);
    expect((await createClass(suspendedTutor.auth)).status).toBe(403);

    const openClass = await createClass(tutor.auth, { ...classBody('Open class'), status: 'open' });
    const moderatorView = await request(app).get(`/api/v1/tutor/classes/${openClass.body.id}`).set(moderator.auth);
    expect(moderatorView.status).toBe(200);
    expect(moderatorView.body.join_code).toBeUndefined();
  });

  it('keeps tutors within their own classes and lets admins read all classes', async () => {
    const owner = await makeUser({ role: 'tutor' });
    const otherTutor = await makeUser({ role: 'tutor' });
    const admin = await makeUser({ role: 'admin' });
    const created = await createClass(owner.auth);

    expect((await request(app).get('/api/v1/tutor/classes').set(otherTutor.auth)).body.items).toHaveLength(0);
    expect((await request(app).get(`/api/v1/tutor/classes/${created.body.id}`).set(otherTutor.auth)).status).toBe(404);
    expect((await request(app).patch(`/api/v1/tutor/classes/${created.body.id}`).set(otherTutor.auth).send({ title: 'Changed title' })).status).toBe(404);
    expect((await request(app).delete(`/api/v1/tutor/classes/${created.body.id}`).set(otherTutor.auth)).status).toBe(404);
    expect((await request(app).get(`/api/v1/tutor/classes/${created.body.id}`).set(admin.auth)).status).toBe(200);
  });

  it('generates and rotates non-guessable join codes and audits class changes', async () => {
    const tutor = await makeUser({ role: 'tutor' });
    const created = await createClass(tutor.auth, { ...classBody(), status: 'open' });
    expect(created.status).toBe(201);
    expect(created.body.join_code).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    const rotated = await request(app).post(`/api/v1/tutor/classes/${created.body.id}/join-code/regenerate`).set(tutor.auth);
    expect(rotated.status).toBe(200);
    expect(rotated.body.join_code).not.toBe(created.body.join_code);

    const updated = await request(app).patch(`/api/v1/tutor/classes/${created.body.id}`).set(tutor.auth).send({ description: 'An updated beginner friendly class' });
    expect(updated.status).toBe(200);
    const archived = await request(app).delete(`/api/v1/tutor/classes/${created.body.id}`).set(tutor.auth);
    expect(archived.body.status).toBe('archived');
    expect(await prisma.auditLog.count({ where: { action: { in: ['class.create', 'class.update', 'class.archive', 'class.join_code.rotate'] } } })).toBe(4);
  });

  it('creates a join code when a draft class is opened', async () => {
    const tutor = await makeUser({ role: 'tutor' });
    const draft = await createClass(tutor.auth);
    expect(draft.body.join_code).toBeNull();
    const opened = await request(app).patch(`/api/v1/tutor/classes/${draft.body.id}`).set(tutor.auth).send({ status: 'open' });
    expect(opened.body.join_code).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    const closed = await request(app).patch(`/api/v1/tutor/classes/${draft.body.id}`).set(tutor.auth).send({ status: 'closed' });
    expect(closed.body.join_code).toBeNull();
    const reopened = await request(app).patch(`/api/v1/tutor/classes/${draft.body.id}`).set(tutor.auth).send({ status: 'open' });
    expect(reopened.body.join_code).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(reopened.body.join_code).not.toBe(opened.body.join_code);
  });

  it('validates class dates and filters unsafe titles and descriptions', async () => {
    const tutor = await makeUser({ role: 'tutor' });
    const unsafe = await createClass(tutor.auth, { ...classBody(), description: 'Email me at learner@example.com' });
    expect(unsafe.status).toBe(400);
    expect(unsafe.body.code).toBe('PERSONAL_INFO');

    const invalidDates = await createClass(tutor.auth, {
      ...classBody(),
      starts_on: '2027-06-02',
      ends_on: '2027-06-01',
    });
    expect(invalidDates.body.code).toBe('VALIDATION_ERROR');
  });

  it('requires HTTPS meeting URLs and supports session CRUD', async () => {
    const tutor = await makeUser({ role: 'tutor' });
    const createdClass = await createClass(tutor.auth);
    const path = `/api/v1/tutor/classes/${createdClass.body.id}/sessions`;
    const insecure = await request(app).post(path).set(tutor.auth).send(sessionBody({ meeting_url: 'http://meet.example.com/room' }));
    expect(insecure.status).toBe(400);
    expect(insecure.body.code).toBe('VALIDATION_ERROR');

    const created = await request(app).post(path).set(tutor.auth).send(sessionBody({ meeting_url: 'https://meet.example.com/room' }));
    expect(created.status).toBe(201);
    expect((await request(app).get(path).set(tutor.auth)).body.items).toHaveLength(1);
    const updated = await request(app).patch(`${path}/${created.body.id}`).set(tutor.auth).send({ notes: 'Bring your notebook.' });
    expect(updated.status).toBe(200);
    expect((await request(app).delete(`${path}/${created.body.id}`).set(tutor.auth)).status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: { in: ['class.session.create', 'class.session.update', 'class.session.delete'] } } })).toBe(3);
  });

  it('requires an eligible, different, designated second person for adult-led minor sessions', async () => {
    const tutor = await makeUser({ role: 'tutor', birth_date: new Date('1990-05-10T00:00:00.000Z') });
    const minor = await makeUser({ birth_date: new Date('2012-05-10T00:00:00.000Z') });
    const classResponse = await createClass(tutor.auth);
    await prisma.enrollment.create({ data: { class_id: classResponse.body.id, user_id: minor.user.id, status: 'active' } });
    const path = `/api/v1/tutor/classes/${classResponse.body.id}/sessions`;

    const missing = await request(app).post(path).set(tutor.auth).send(sessionBody());
    expect(missing.status).toBe(400);
    expect(missing.body.code).toBe('SECOND_PERSON_REQUIRED');

    const unclearedTutor = await makeUser({ role: 'tutor', birth_date: new Date('1990-01-01T00:00:00.000Z') });
    const invalid = await request(app).post(path).set(tutor.auth).send(sessionBody({ second_person_id: unclearedTutor.user.id }));
    expect(invalid.body.code).toBe('SECOND_PERSON_INVALID');

    const moderator = await makeUser({ role: 'moderator', birth_date: new Date('1985-01-01T00:00:00.000Z') });
    const valid = await request(app).post(path).set(tutor.auth).send(sessionBody({ second_person_id: moderator.user.id }));
    expect(valid.status).toBe(201);
    const cleared = await request(app).patch(`${path}/${valid.body.id}`).set(tutor.auth).send({ second_person_id: null });
    expect(cleared.body.code).toBe('SECOND_PERSON_REQUIRED');

    const vettedTutor = await makeUser({
      role: 'tutor',
      birth_date: new Date('1985-01-01T00:00:00.000Z'),
      safeguarding_cleared_at: new Date(),
    });
    const vettedUpdate = await request(app).patch(`${path}/${valid.body.id}`).set(tutor.auth).send({ second_person_id: vettedTutor.user.id });
    expect(vettedUpdate.status).toBe(200);

    const self = await request(app).post(path).set(tutor.auth).send(sessionBody({ second_person_id: tutor.user.id }));
    expect(self.body.code).toBe('SECOND_PERSON_INVALID');
  });

  it('does not require a second person when a tutor under 18 teaches minors', async () => {
    const tutor = await makeUser({ role: 'tutor', birth_date: new Date('2010-05-10T00:00:00.000Z') });
    const minor = await makeUser({ birth_date: new Date('2012-05-10T00:00:00.000Z') });
    const classResponse = await createClass(tutor.auth);
    await prisma.enrollment.create({ data: { class_id: classResponse.body.id, user_id: minor.user.id, status: 'active' } });
    const response = await request(app)
      .post(`/api/v1/tutor/classes/${classResponse.body.id}/sessions`)
      .set(tutor.auth)
      .send(sessionBody());
    expect(response.status).toBe(201);
  });

  it('does not delete a session after attendance has been recorded', async () => {
    const tutor = await makeUser({ role: 'tutor' });
    const member = await makeUser();
    const createdClass = await createClass(tutor.auth);
    const path = `/api/v1/tutor/classes/${createdClass.body.id}/sessions`;
    const session = await request(app).post(path).set(tutor.auth).send(sessionBody());
    await prisma.attendance.create({ data: { session_id: session.body.id, user_id: member.user.id, status: 'present', marked_by: tutor.user.id } });

    const deleted = await request(app).delete(`${path}/${session.body.id}`).set(tutor.auth);
    expect(deleted.status).toBe(409);
    expect(deleted.body.code).toBe('SESSION_HAS_ATTENDANCE');
    expect(await prisma.attendance.count({ where: { session_id: session.body.id } })).toBe(1);
  });

  it('lets only the owning tutor mark active members and returns private attendance views', async () => {
    const tutor = await makeUser({ role: 'tutor' });
    const otherTutor = await makeUser({ role: 'tutor' });
    const member = await makeUser();
    const otherMember = await makeUser();
    const createdClass = await createClass(tutor.auth);
    const classId = createdClass.body.id as string;
    await prisma.enrollment.createMany({
      data: [
        { class_id: classId, user_id: member.user.id, status: 'active' },
        { class_id: classId, user_id: otherMember.user.id, status: 'pending' },
      ],
    });
    const session = await request(app)
      .post(`/api/v1/tutor/classes/${classId}/sessions`)
      .set(tutor.auth)
      .send(sessionBody());
    const sessionId = session.body.id as string;
    const path = `/api/v1/tutor/sessions/${sessionId}/attendance`;

    const marked = await request(app).put(path).set(tutor.auth).send({
      attendance: [{ user_id: member.user.id, status: 'present' }],
    });
    expect(marked.status).toBe(200);
    expect(marked.body).toEqual({ sessionId, updated: 1 });

    const matrix = await request(app).get(`/api/v1/tutor/classes/${classId}/attendance`).set(tutor.auth);
    expect(matrix.body.items).toHaveLength(1);
    expect(matrix.body.items[0].user).toEqual({ id: member.user.id, username: member.user.username, avatar_url: member.user.avatar_url });
    expect(matrix.body.items[0].summary).toEqual({ present: 1, absent: 0, excused: 0, unmarked: 0 });

    const mine = await request(app).get(`/api/v1/classes/${classId}/my-attendance`).set(member.auth);
    expect(mine.body.attendance[0]).toMatchObject({ session_id: sessionId, status: 'present' });
    expect((await request(app).get(`/api/v1/classes/${classId}/my-attendance`).set(otherMember.auth)).status).toBe(404);
    expect((await request(app).put(path).set(otherTutor.auth).send({
      attendance: [{ user_id: member.user.id, status: 'absent' }],
    })).status).toBe(404);
    expect((await request(app).put(path).set(tutor.auth).send({
      attendance: [{ user_id: otherMember.user.id, status: 'present' }],
    })).body.code).toBe('MEMBER_NOT_ENROLLED');
    expect((await request(app).put(path).set(tutor.auth).send({
      attendance: [
        { user_id: member.user.id, status: 'present' },
        { user_id: member.user.id, status: 'absent' },
      ],
    })).body.code).toBe('VALIDATION_ERROR');
    expect(await prisma.auditLog.count({ where: { action: 'attendance.mark' } })).toBe(1);
  });

  it('returns attendance and Learn progress only for enrolled students in the tutor’s class', async () => {
    const tutor = await makeUser({ role: 'tutor' });
    const otherTutor = await makeUser({ role: 'tutor' });
    const admin = await makeUser({ role: 'admin' });
    const moderator = await makeUser({ role: 'moderator' });
    const first = await makeUser();
    const second = await makeUser();
    const pending = await makeUser();
    const createdClass = await createClass(tutor.auth);
    const classId = createdClass.body.id as string;
    await prisma.enrollment.createMany({
      data: [
        { class_id: classId, user_id: first.user.id, status: 'active' },
        { class_id: classId, user_id: second.user.id, status: 'active' },
        { class_id: classId, user_id: pending.user.id, status: 'pending' },
      ],
    });
    const sessions = await Promise.all(
      Array.from({ length: 4 }, (_, index) =>
        prisma.classSession.create({
          data: {
            class_id: classId,
            starts_at: new Date(Date.now() + (index + 1) * 60 * 60_000),
            ends_at: new Date(Date.now() + (index + 2) * 60 * 60_000),
          },
        })
      )
    );
    await prisma.attendance.createMany({
      data: [
        { session_id: sessions[0]!.id, user_id: first.user.id, status: 'present', marked_by: tutor.user.id },
        { session_id: sessions[1]!.id, user_id: first.user.id, status: 'absent', marked_by: tutor.user.id },
        { session_id: sessions[2]!.id, user_id: first.user.id, status: 'excused', marked_by: tutor.user.id },
      ],
    });

    const path = `/api/v1/tutor/classes/${classId}/progress`;
    const response = await request(app).get(path).set(tutor.auth);
    expect(response.status).toBe(200);
    expect(response.body.sessions_count).toBe(4);
    expect(response.body.items).toHaveLength(2);
    const firstProgress = response.body.items.find((item: { user: { id: string } }) => item.user.id === first.user.id);
    expect(firstProgress.user).toEqual({ id: first.user.id, username: first.user.username, avatar_url: first.user.avatar_url });
    expect(firstProgress.attendance).toEqual({ present: 1, absent: 1, excused: 1, unmarked: 1, rate: 50 });
    expect(firstProgress.learn_progress).toEqual({ linked_tracks: [], completed_lessons: 0, track_linkage_available: false });
    const secondProgress = response.body.items.find((item: { user: { id: string } }) => item.user.id === second.user.id);
    expect(secondProgress.attendance.rate).toBeNull();
    expect((await request(app).get(path).set(otherTutor.auth)).status).toBe(404);
    expect((await request(app).get(path).set(moderator.auth)).status).toBe(403);
    expect((await request(app).get(path).set(admin.auth)).status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: 'class.progress.view' } })).toBe(2);
  });
});
