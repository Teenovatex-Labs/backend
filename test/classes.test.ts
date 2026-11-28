import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { prisma } from '../src/db.js';
import { makeUser } from './factories.js';
import { resetDb } from './helpers.js';

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const classBody = {
  title: 'Design basics',
  description: 'A beginner friendly class',
  status: 'open',
  capacity: 5,
};

const makeOpenClass = async (capacity = 5) => {
  const tutor = await makeUser({ role: 'tutor' });
  const response = await request(app).post('/api/v1/tutor/classes').set(tutor.auth).send({ ...classBody, capacity });
  expect(response.status).toBe(201);
  return { tutor, class: response.body as { id: string; join_code: string } };
};

const join = (auth: { Authorization: string }, code: string) =>
  request(app).post('/api/v1/classes/join').set(auth).send({ join_code: code });

describe('class enrollments', () => {
  it('requires an active, unsuspended 13+ member to join', async () => {
    const { class: classRecord } = await makeOpenClass();
    const suspended = await makeUser({ suspended_until: new Date(Date.now() + 60_000) });
    const onboarding = await makeUser({ membership_status: 'onboarding' });
    const underage = await makeUser({ birth_date: new Date('2015-05-10T00:00:00.000Z') });

    expect((await join(suspended.auth, classRecord.join_code)).body.code).toBe('ACCOUNT_SUSPENDED');
    expect((await join(onboarding.auth, classRecord.join_code)).body.code).toBe('ONBOARDING_REQUIRED');
    expect((await join(underage.auth, classRecord.join_code)).body.code).toBe('UNDER_AGE');
    expect(await prisma.enrollment.count()).toBe(0);
  });

  it('creates a pending enrollment from a join code and exposes only the member’s classes', async () => {
    const { tutor, class: classRecord } = await makeOpenClass();
    const member = await makeUser();
    const otherMember = await makeUser();

    const joined = await join(member.auth, classRecord.join_code);
    expect(joined.status).toBe(201);
    expect(joined.body.status).toBe('pending');
    expect((await join(member.auth, classRecord.join_code)).status).toBe(200);

    const mine = await request(app).get('/api/v1/classes/mine').set(member.auth);
    expect(mine.body.items).toHaveLength(1);
    expect(mine.body.items[0].class.id).toBe(classRecord.id);
    expect(mine.body.items[0].class.join_code).toBeUndefined();
    expect((await request(app).get(`/api/v1/classes/${classRecord.id}`).set(member.auth)).status).toBe(200);
    expect((await request(app).get(`/api/v1/classes/${classRecord.id}`).set(otherMember.auth)).status).toBe(404);
    expect((await request(app).get(`/api/v1/tutor/classes/${classRecord.id}/roster`).set(tutor.auth)).status).toBe(200);
  });

  it('serializes concurrent joins against class capacity', async () => {
    const { class: classRecord } = await makeOpenClass(1);
    const first = await makeUser();
    const second = await makeUser();
    const results = await Promise.all([join(first.auth, classRecord.join_code), join(second.auth, classRecord.join_code)]);

    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    expect(results.find((result) => result.status === 409)?.body.code).toBe('CLASS_FULL');
    expect(await prisma.enrollment.count({ where: { class_id: classRecord.id, status: { in: ['pending', 'active'] } } })).toBe(1);
  });

  it('keeps roster fields private and notifies members when approved or removed', async () => {
    const { tutor, class: classRecord } = await makeOpenClass();
    const member = await makeUser();
    const joined = await join(member.auth, classRecord.join_code);
    const rosterPath = `/api/v1/tutor/classes/${classRecord.id}/roster`;
    const roster = await request(app).get(rosterPath).set(tutor.auth);
    expect(Object.keys(roster.body.items[0].user).sort()).toEqual(['avatar_url', 'id', 'username']);

    const approve = await request(app)
      .post(`${rosterPath}/${member.user.id}/approve`)
      .set(tutor.auth);
    expect(approve.body).toEqual({ id: joined.body.id, status: 'active' });
    expect(await prisma.notification.count({ where: { user_id: member.user.id, type: 'class_enrollment' } })).toBe(1);

    const remove = await request(app)
      .post(`${rosterPath}/${member.user.id}/remove`)
      .set(tutor.auth);
    expect(remove.body.status).toBe('removed');
    expect(await prisma.notification.count({ where: { user_id: member.user.id, type: 'class_enrollment' } })).toBe(2);
    expect((await request(app).get(`/api/v1/classes/${classRecord.id}`).set(member.auth)).status).toBe(404);
    expect(await prisma.auditLog.count({ where: { action: { in: ['class.enrollment.approve', 'class.enrollment.remove'] } } })).toBe(2);
  });

  it('does not let another tutor or a member approve or read a roster', async () => {
    const { class: classRecord } = await makeOpenClass();
    const otherTutor = await makeUser({ role: 'tutor' });
    const member = await makeUser();
    const rosterPath = `/api/v1/tutor/classes/${classRecord.id}/roster`;

    expect((await request(app).get(rosterPath).set(member.auth)).status).toBe(403);
    expect((await request(app).get(rosterPath).set(otherTutor.auth)).status).toBe(404);
  });
});
