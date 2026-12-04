import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { prisma } from '../src/db.js';
import { makeUser } from './factories.js';
import { resetDb } from './helpers.js';

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const adultBirthDate = new Date('1988-05-10T00:00:00.000Z');
const minorBirthDate = new Date('2012-05-10T00:00:00.000Z');

const setupAdultMinorClass = async () => {
  const tutor = await makeUser({ role: 'tutor', birth_date: adultBirthDate });
  const secondPerson = await makeUser({ role: 'moderator', birth_date: adultBirthDate });
  const admin = await makeUser({ role: 'admin', birth_date: adultBirthDate });
  const minor = await makeUser({ birth_date: minorBirthDate });
  const otherTutor = await makeUser({ role: 'tutor', birth_date: adultBirthDate, safeguarding_cleared_at: new Date() });

  const classRes = await request(app).post('/api/v1/tutor/classes').set(tutor.auth).send({
    title: 'Robotics Workshop',
    description: 'Weekly hands-on robotics session',
    status: 'open',
  });
  expect(classRes.status).toBe(201);
  const classId = classRes.body.id as string;

  await prisma.enrollment.create({
    data: { class_id: classId, user_id: minor.user.id, status: 'active' },
  });

  return { tutor, secondPerson, admin, minor, otherTutor, classId };
};

describe('second-person presence confirmation', () => {
  it('lets the designated second person confirm once after session start and records who, when, and an audit entry', async () => {
    const { tutor, secondPerson, admin, classId } = await setupAdultMinorClass();
    const startsAt = new Date(Date.now() - 30 * 60_000).toISOString();
    const endsAt = new Date(Date.now() + 30 * 60_000).toISOString();

    const sessionRes = await request(app)
      .post(`/api/v1/tutor/classes/${classId}/sessions`)
      .set(tutor.auth)
      .send({ starts_at: startsAt, ends_at: endsAt, second_person_id: secondPerson.user.id });
    expect(sessionRes.status).toBe(201);
    const sessionId = sessionRes.body.id as string;

    const confirmRes = await request(app)
      .post(`/api/v1/tutor/sessions/${sessionId}/second-person-confirm`)
      .set(secondPerson.auth);
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.second_person_confirmed_by).toBe(secondPerson.user.id);
    expect(confirmRes.body.second_person_confirmed_at).toBeTruthy();

    const stored = await prisma.classSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(stored.second_person_confirmed_by).toBe(secondPerson.user.id);
    expect(stored.second_person_confirmed_at).not.toBeNull();

    const audits = await prisma.auditLog.findMany({
      where: { action: 'class_session.presence_confirmed', target_id: sessionId },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]!.actor_id).toBe(secondPerson.user.id);

    // Duplicate confirmation is rejected cleanly.
    const dupRes = await request(app)
      .post(`/api/v1/tutor/sessions/${sessionId}/second-person-confirm`)
      .set(secondPerson.auth);
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.code).toBe('ALREADY_CONFIRMED');

    // Once confirmed, the tutor or an admin cannot silently swap the second person, reschedule, or delete.
    const editRes = await request(app)
      .patch(`/api/v1/tutor/classes/${classId}/sessions/${sessionId}`)
      .set(admin.auth)
      .send({ second_person_id: admin.user.id });
    expect(editRes.status).toBe(409);
    expect(editRes.body.code).toBe('PRESENCE_ALREADY_CONFIRMED');

    const delRes = await request(app)
      .delete(`/api/v1/tutor/classes/${classId}/sessions/${sessionId}`)
      .set(tutor.auth);
    expect(delRes.status).toBe(409);
    expect(delRes.body.code).toBe('PRESENCE_ALREADY_CONFIRMED');
  });

  it('rejects unauthenticated callers, members, the tutor, non-designated admins, and other tutors', async () => {
    const { tutor, secondPerson, admin, otherTutor, classId } = await setupAdultMinorClass();
    const member = await makeUser();
    const startsAt = new Date(Date.now() - 30 * 60_000).toISOString();
    const endsAt = new Date(Date.now() + 30 * 60_000).toISOString();

    const sessionRes = await request(app)
      .post(`/api/v1/tutor/classes/${classId}/sessions`)
      .set(tutor.auth)
      .send({ starts_at: startsAt, ends_at: endsAt, second_person_id: secondPerson.user.id });
    const sessionId = sessionRes.body.id as string;
    const path = `/api/v1/tutor/sessions/${sessionId}/second-person-confirm`;

    expect((await request(app).post(path)).status).toBe(401);
    expect((await request(app).post(path).set(member.auth)).status).toBe(403);

    const byTutor = await request(app).post(path).set(tutor.auth);
    expect(byTutor.status).toBe(403);
    expect(byTutor.body.code).toBe('NOT_DESIGNATED_SECOND_PERSON');

    const byAdmin = await request(app).post(path).set(admin.auth);
    expect(byAdmin.status).toBe(403);
    expect(byAdmin.body.code).toBe('NOT_DESIGNATED_SECOND_PERSON');

    const byOtherTutor = await request(app).post(path).set(otherTutor.auth);
    expect(byOtherTutor.status).toBe(403);
    expect(byOtherTutor.body.code).toBe('NOT_DESIGNATED_SECOND_PERSON');

    const stored = await prisma.classSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(stored.second_person_confirmed_at).toBeNull();
  });

  it('rejects confirmation before session start and for non-adult-to-minor sessions', async () => {
    const { tutor, secondPerson, classId } = await setupAdultMinorClass();

    // Future session cannot be confirmed yet.
    const futureSession = await request(app)
      .post(`/api/v1/tutor/classes/${classId}/sessions`)
      .set(tutor.auth)
      .send({
        starts_at: new Date(Date.now() + 60 * 60_000).toISOString(),
        ends_at: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
        second_person_id: secondPerson.user.id,
      });
    const earlyRes = await request(app)
      .post(`/api/v1/tutor/sessions/${futureSession.body.id}/second-person-confirm`)
      .set(secondPerson.auth);
    expect(earlyRes.status).toBe(409);
    expect(earlyRes.body.code).toBe('SESSION_NOT_STARTED');

    // Adult-only class with optional second_person_id is rejected as PRESENCE_NOT_REQUIRED.
    const adultStudent = await makeUser({ birth_date: adultBirthDate });
    const adultClass = await request(app).post('/api/v1/tutor/classes').set(tutor.auth).send({
      title: 'Adult Lab',
      description: 'Workshop for adult learners only',
      status: 'open',
    });
    await prisma.enrollment.create({
      data: { class_id: adultClass.body.id, user_id: adultStudent.user.id, status: 'active' },
    });
    const adultSession = await request(app)
      .post(`/api/v1/tutor/classes/${adultClass.body.id}/sessions`)
      .set(tutor.auth)
      .send({
        starts_at: new Date(Date.now() - 30 * 60_000).toISOString(),
        ends_at: new Date(Date.now() + 30 * 60_000).toISOString(),
        second_person_id: secondPerson.user.id,
      });
    const notRequiredRes = await request(app)
      .post(`/api/v1/tutor/sessions/${adultSession.body.id}/second-person-confirm`)
      .set(secondPerson.auth);
    expect(notRequiredRes.status).toBe(409);
    expect(notRequiredRes.body.code).toBe('PRESENCE_NOT_REQUIRED');
  });

  it('serializes concurrent confirmations so only one succeeds and audits once', async () => {
    const { tutor, secondPerson, classId } = await setupAdultMinorClass();
    const sessionRes = await request(app)
      .post(`/api/v1/tutor/classes/${classId}/sessions`)
      .set(tutor.auth)
      .send({
        starts_at: new Date(Date.now() - 10 * 60_000).toISOString(),
        ends_at: new Date(Date.now() + 50 * 60_000).toISOString(),
        second_person_id: secondPerson.user.id,
      });
    const sessionId = sessionRes.body.id as string;

    const [first, second] = await Promise.all([
      request(app).post(`/api/v1/tutor/sessions/${sessionId}/second-person-confirm`).set(secondPerson.auth),
      request(app).post(`/api/v1/tutor/sessions/${sessionId}/second-person-confirm`).set(secondPerson.auth),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect(
      await prisma.auditLog.count({
        where: { action: 'class_session.presence_confirmed', target_id: sessionId },
      })
    ).toBe(1);
  });

  it('lists overdue unconfirmed adult-to-minor sessions for permitted reviewers and flags them once in audit logs', async () => {
    const { tutor, secondPerson, admin, classId } = await setupAdultMinorClass();
    const member = await makeUser();

    // Overdue by 30 minutes (past the 15-minute grace period) -> should appear & get flagged.
    const overdueSession = await prisma.classSession.create({
      data: {
        class_id: classId,
        starts_at: new Date(Date.now() - 90 * 60_000),
        ends_at: new Date(Date.now() - 30 * 60_000),
        second_person_id: secondPerson.user.id,
      },
    });

    // Ended 5 minutes ago (still within 15-minute grace period) -> should NOT appear yet.
    await prisma.classSession.create({
      data: {
        class_id: classId,
        starts_at: new Date(Date.now() - 65 * 60_000),
        ends_at: new Date(Date.now() - 5 * 60_000),
        second_person_id: secondPerson.user.id,
      },
    });

    // Already confirmed overdue session -> should NOT appear.
    await prisma.classSession.create({
      data: {
        class_id: classId,
        starts_at: new Date(Date.now() - 180 * 60_000),
        ends_at: new Date(Date.now() - 120 * 60_000),
        second_person_id: secondPerson.user.id,
        second_person_confirmed_at: new Date(Date.now() - 150 * 60_000),
        second_person_confirmed_by: secondPerson.user.id,
      },
    });

    const path = '/api/v1/admin/sessions/unconfirmed-presence';
    expect((await request(app).get(path)).status).toBe(401);
    expect((await request(app).get(path).set(member.auth)).status).toBe(403);
    expect((await request(app).get(path).set(tutor.auth)).status).toBe(403);

    const firstRead = await request(app).get(path).set(admin.auth);
    expect(firstRead.status).toBe(200);
    expect(firstRead.body.grace_period_minutes).toBe(15);
    expect(firstRead.body.items).toHaveLength(1);
    expect(firstRead.body.items[0]).toMatchObject({
      session_id: overdueSession.id,
      class_id: classId,
      tutor_id: tutor.user.id,
      second_person_id: secondPerson.user.id,
      status: 'unconfirmed',
    });
    expect(firstRead.body.items[0].presence_flagged_at).toBeTruthy();

    // Reading again does not create a duplicate flag audit log.
    const secondRead = await request(app).get(path).set(secondPerson.auth);
    expect(secondRead.status).toBe(200);
    expect(secondRead.body.items).toHaveLength(1);
    expect(
      await prisma.auditLog.count({
        where: { action: 'class_session.presence_missing_flagged', target_id: overdueSession.id },
      })
    ).toBe(1);

    // Late confirmation removes the session from the unconfirmed review list.
    const lateConfirm = await request(app)
      .post(`/api/v1/tutor/sessions/${overdueSession.id}/second-person-confirm`)
      .set(secondPerson.auth);
    expect(lateConfirm.status).toBe(200);

    const afterConfirm = await request(app).get(path).set(admin.auth);
    expect(afterConfirm.status).toBe(200);
    expect(afterConfirm.body.items).toHaveLength(0);
  });
});
