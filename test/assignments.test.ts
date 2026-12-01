import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { prisma } from '../src/db.js';
import { makeUser } from './factories.js';
import { resetDb } from './helpers.js';

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const createOpenClass = async (auth: { Authorization: string }) => {
  const response = await request(app).post('/api/v1/tutor/classes').set(auth).send({
    title: 'Design basics',
    description: 'A beginner friendly class',
    status: 'open',
  });
  expect(response.status).toBe(201);
  return response.body as { id: string };
};

describe('class assignments', () => {
  it('lets an owner tutor draft, publish, update and close assignments', async () => {
    const tutor = await makeUser({ role: 'tutor' });
    const member = await makeUser();
    const classRecord = await createOpenClass(tutor.auth);
    await prisma.enrollment.create({ data: { class_id: classRecord.id, user_id: member.user.id, status: 'active' } });
    const path = `/api/v1/tutor/classes/${classRecord.id}/assignments`;

    const invalidResource = await request(app).post(path).set(tutor.auth).send({
      title: 'Design task',
      instructions: 'Create a small design.',
      max_points: 10,
      resources: [{ label: 'Insecure', url: 'http://example.com' }],
    });
    expect(invalidResource.status).toBe(400);

    const unsafeLabel = await request(app).post(path).set(tutor.auth).send({
      title: 'Design task',
      instructions: 'Create a small design.',
      max_points: 10,
      resources: [{ label: 'Contact learner@example.com', url: 'https://example.com/brief' }],
    });
    expect(unsafeLabel.body.code).toBe('PERSONAL_INFO');

    const created = await request(app).post(path).set(tutor.auth).send({
      title: 'Design task',
      instructions: 'Create a small design.',
      due_at: '2027-01-01T10:00:00.000Z',
      max_points: 10,
      resources: [{ label: 'Brief', url: 'https://example.com/brief' }],
    });
    expect(created.status).toBe(201);
    expect(created.body.status).toBe('draft');
    expect(created.body.resources).toHaveLength(1);
    expect((await request(app).get(`/api/v1/classes/${classRecord.id}/assignments`).set(member.auth)).body.items).toHaveLength(0);

    const published = await request(app)
      .patch(`${path}/${created.body.id}`)
      .set(tutor.auth)
      .send({ status: 'published', resources: [{ label: 'Updated brief', url: 'https://example.com/new-brief' }] });
    expect(published.status).toBe(200);
    expect(published.body.resources).toHaveLength(1);
    expect(published.body.resources[0].label).toBe('Updated brief');

    const visible = await request(app).get(`/api/v1/classes/${classRecord.id}/assignments`).set(member.auth);
    expect(visible.body.items).toHaveLength(1);
    expect(visible.body.items[0].id).toBe(created.body.id);
    expect(visible.body.items[0].resources[0].url).toBe('https://example.com/new-brief');
    expect(visible.body.items[0].created_by).toBeUndefined();

    const closed = await request(app).delete(`${path}/${created.body.id}`).set(tutor.auth);
    expect(closed.status).toBe(200);
    expect(closed.body.status).toBe('closed');
    expect((await request(app).get(`/api/v1/classes/${classRecord.id}/assignments`).set(member.auth)).body.items).toHaveLength(0);
    expect(await prisma.auditLog.count({ where: { action: { in: ['assignment.create', 'assignment.update', 'assignment.close'] } } })).toBe(3);
  });

  it('restricts assignment management to the class tutor and student reads to active enrollees', async () => {
    const tutor = await makeUser({ role: 'tutor' });
    const otherTutor = await makeUser({ role: 'tutor' });
    const member = await makeUser();
    const otherMember = await makeUser();
    const moderator = await makeUser({ role: 'moderator' });
    const classRecord = await createOpenClass(tutor.auth);
    await prisma.enrollment.create({ data: { class_id: classRecord.id, user_id: member.user.id, status: 'active' } });
    const path = `/api/v1/tutor/classes/${classRecord.id}/assignments`;

    expect((await request(app).get(path).set(otherTutor.auth)).status).toBe(404);
    expect((await request(app).get(path).set(moderator.auth)).status).toBe(403);
    expect((await request(app).get(`/api/v1/classes/${classRecord.id}/assignments`).set(otherMember.auth)).status).toBe(404);
    expect((await request(app).post(path).set(otherTutor.auth).send({
      title: 'Design task',
      instructions: 'Create a small design.',
      max_points: 10,
    })).status).toBe(404);
  });

  it('keeps submissions private, flags late work, and returns audited grades', async () => {
    const tutor = await makeUser({ role: 'tutor' });
    const otherTutor = await makeUser({ role: 'tutor' });
    const member = await makeUser();
    const otherMember = await makeUser();
    const classRecord = await createOpenClass(tutor.auth);
    await prisma.enrollment.createMany({
      data: [
        { class_id: classRecord.id, user_id: member.user.id, status: 'active' },
        { class_id: classRecord.id, user_id: otherMember.user.id, status: 'active' },
      ],
    });
    const assignmentPath = `/api/v1/tutor/classes/${classRecord.id}/assignments`;
    const created = await request(app).post(assignmentPath).set(tutor.auth).send({
      title: 'Design task',
      instructions: 'Create a small design.',
      due_at: '2020-01-01T10:00:00.000Z',
      max_points: 10,
      status: 'published',
    });
    expect(created.status).toBe(201);
    const assignmentId = created.body.id as string;
    const studentPath = `/api/v1/classes/${classRecord.id}/assignments/${assignmentId}/submission`;

    const submitted = await request(app).post(studentPath).set(member.auth).send({ text: 'My completed work' });
    expect(submitted.status).toBe(201);
    expect(submitted.body.submission.is_late).toBe(true);
    const duplicate = await request(app).post(studentPath).set(member.auth).send({ text: 'Duplicate' });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe('SUBMISSION_EXISTS');
    const updatedSubmission = await request(app).patch(studentPath).set(member.auth).send({ text: 'Updated late work' });
    expect(updatedSubmission.status).toBe(200);
    expect(updatedSubmission.body.submission.is_late).toBe(true);
    expect((await request(app).get(studentPath).set(otherMember.auth)).body.submission).toBeNull();

    const submissionsPath = `${assignmentPath}/${assignmentId}/submissions`;
    const listed = await request(app).get(submissionsPath).set(tutor.auth);
    expect(listed.status).toBe(200);
    expect(listed.body.items).toHaveLength(1);
    expect(listed.body.items[0].user.id).toBe(member.user.id);
    expect(listed.body.items[0].text).toBe('Updated late work');

    const gradePath = `${submissionsPath}/${submitted.body.submission.id}/grade`;
    expect((await request(app).patch(gradePath).set(otherTutor.auth).send({ points: 8, feedback: 'Good work' })).status).toBe(404);
    expect((await request(app).patch(gradePath).set(tutor.auth).send({ points: 11, feedback: 'Too many points' })).status).toBe(400);
    const personalInfo = await request(app).patch(gradePath).set(tutor.auth).send({
      points: 8,
      feedback: 'Contact learner@example.com',
    });
    expect(personalInfo.status).toBe(400);

    const graded = await request(app).patch(gradePath).set(tutor.auth).send({ points: 8, feedback: 'Good work' });
    expect(graded.status).toBe(200);
    expect(graded.body.status).toBe('returned');
    const ownResult = await request(app).get(studentPath).set(member.auth);
    expect(ownResult.body.submission.grade).toMatchObject({ points: 8, feedback: 'Good work' });
    expect((await request(app).get(studentPath).set(otherMember.auth)).body.submission).toBeNull();
    expect(await prisma.auditLog.count({ where: { action: 'grade.set' } })).toBe(1);
    expect(await prisma.notification.count({ where: { user_id: member.user.id, type: 'assignment_grade' } })).toBe(1);
  });
});
