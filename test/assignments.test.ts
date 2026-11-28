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
});
