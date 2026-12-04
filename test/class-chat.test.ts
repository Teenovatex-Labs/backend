import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { prisma } from '../src/db.js';
import { makeUser } from './factories.js';
import { resetDb } from './helpers.js';

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const makeOpenClass = async (auth: { Authorization: string }) => {
  const response = await request(app).post('/api/v1/tutor/classes').set(auth).send({
    title: 'Design basics',
    description: 'A beginner friendly class',
    status: 'open',
  });
  expect(response.status).toBe(201);
  return response.body as { id: string; join_code: string };
};

describe('class chat', () => {
  it('creates the chat on open and synchronizes membership with approvals and removals', async () => {
    const tutor = await makeUser({ role: 'tutor' });
    const student = await makeUser();
    const classRecord = await makeOpenClass(tutor.auth);
    const convo = await prisma.conversation.findUnique({ where: { class_id: classRecord.id } });
    expect(convo).not.toBeNull();
    expect(await prisma.conversationMember.count({ where: { conversation_id: convo!.id } })).toBe(1);

    const joined = await request(app).post('/api/v1/classes/join').set(student.auth).send({ join_code: classRecord.join_code });
    const approved = await request(app)
      .post(`/api/v1/tutor/classes/${classRecord.id}/roster/${student.user.id}/approve`)
      .set(tutor.auth);
    expect(approved.status).toBe(200);
    expect(await prisma.conversationMember.count({ where: { conversation_id: convo!.id } })).toBe(2);

    const listed = await request(app).get('/api/v1/messages/conversations').set(student.auth);
    const chat = listed.body.conversations.find((item: { with: { class_id?: string } }) => item.with.class_id === classRecord.id);
    expect(chat).toBeDefined();
    expect((await request(app).post(`/api/v1/messages/conversations/${chat.id}/messages`).set(student.auth).send({ body: 'Hello class.' })).status).toBe(201);
    expect((await request(app).post(`/api/v1/messages/conversations/${chat.id}/messages`).set(student.auth).send({ body: 'Contact me at student@example.com' })).body.code).toBe('PERSONAL_INFO');

    const removed = await request(app)
      .post(`/api/v1/tutor/classes/${classRecord.id}/roster/${student.user.id}/remove`)
      .set(tutor.auth);
    expect(removed.status).toBe(200);
    expect(await prisma.conversationMember.findUnique({
      where: { conversation_id_user_id: { conversation_id: chat.id, user_id: student.user.id } },
    })).toBeNull();
    expect((await request(app).get(`/api/v1/messages/conversations/${chat.id}`).set(student.auth)).status).toBe(404);
    expect(joined.body.status).toBe('pending');
  });

  it('blocks tutor-to-student DMs while an active class enrollment exists', async () => {
    const tutor = await makeUser({ role: 'tutor' });
    const student = await makeUser();
    const direct = await request(app).post('/api/v1/messages/conversations').set(tutor.auth).send({ username: student.user.username });
    expect(direct.status).toBe(200);
    const classRecord = await makeOpenClass(tutor.auth);
    await request(app).post('/api/v1/classes/join').set(student.auth).send({ join_code: classRecord.join_code });
    await request(app).post(`/api/v1/tutor/classes/${classRecord.id}/roster/${student.user.id}/approve`).set(tutor.auth);

    expect((await request(app).post('/api/v1/messages/conversations').set(tutor.auth).send({ username: student.user.username })).body.code).toBe('CLASS_CHAT_REQUIRED');
    expect((await request(app).get(`/api/v1/messages/conversations/${direct.body.id}`).set(student.auth)).body.code).toBe('CLASS_CHAT_REQUIRED');
    expect((await request(app).post(`/api/v1/messages/conversations/${direct.body.id}/messages`).set(tutor.auth).send({ body: 'Private message' })).body.code).toBe('CLASS_CHAT_REQUIRED');
    const tutorList = await request(app).get('/api/v1/messages/conversations').set(tutor.auth);
    expect(tutorList.body.conversations.some((item: { id: string }) => item.id === direct.body.id)).toBe(false);
  });

  it('revokes class chat access for suspended members and tutors', async () => {
    const tutor = await makeUser({ role: 'tutor' });
    const student = await makeUser();
    const classRecord = await makeOpenClass(tutor.auth);
    await request(app).post('/api/v1/classes/join').set(student.auth).send({ join_code: classRecord.join_code });
    await request(app).post(`/api/v1/tutor/classes/${classRecord.id}/roster/${student.user.id}/approve`).set(tutor.auth);
    const listed = await request(app).get('/api/v1/messages/conversations').set(student.auth);
    const chat = listed.body.conversations.find((item: { with: { class_id?: string } }) => item.with.class_id === classRecord.id);
    expect(chat).toBeDefined();

    await prisma.user.update({ where: { id: student.user.id }, data: { suspended_until: new Date(Date.now() + 60_000) } });
    expect((await request(app).get(`/api/v1/messages/conversations/${chat.id}`).set(student.auth)).status).toBe(404);
    await prisma.user.update({ where: { id: student.user.id }, data: { suspended_until: null } });

    await prisma.user.update({ where: { id: tutor.user.id }, data: { suspended_until: new Date(Date.now() + 60_000) } });
    expect((await request(app).get(`/api/v1/messages/conversations/${chat.id}`).set(tutor.auth)).status).toBe(404);
  });

  it('allows moderator chat review only with a message report and audits staff views', async () => {
    const tutor = await makeUser({ role: 'tutor' });
    const student = await makeUser();
    const moderator = await makeUser({ role: 'moderator' });
    const admin = await makeUser({ role: 'admin' });
    const classRecord = await makeOpenClass(tutor.auth);
    await request(app).post('/api/v1/classes/join').set(student.auth).send({ join_code: classRecord.join_code });
    await request(app).post(`/api/v1/tutor/classes/${classRecord.id}/roster/${student.user.id}/approve`).set(tutor.auth);
    const listed = await request(app).get('/api/v1/messages/conversations').set(student.auth);
    const chat = listed.body.conversations.find((item: { with: { class_id?: string } }) => item.with.class_id === classRecord.id);
    const sent = await request(app).post(`/api/v1/messages/conversations/${chat.id}/messages`).set(student.auth).send({ body: 'Please review this message.' });

    expect((await request(app).get(`/api/v1/admin/classes/${classRecord.id}/chat`).set(moderator.auth)).body.code).toBe('REPORT_REQUIRED');
    const report = await request(app).post('/api/v1/reports').set(tutor.auth).send({
      target_type: 'message',
      target_id: sent.body.id,
      reason: 'unsafe_contact',
    });
    expect(report.status).toBe(201);
    const reviewed = await request(app).get(`/api/v1/admin/classes/${classRecord.id}/chat`).set(moderator.auth);
    expect(reviewed.status).toBe(200);
    expect(reviewed.body.read_only).toBe(true);
    expect(reviewed.body.messages[0].body).toBe('Please review this message.');

    const adminView = await request(app).get(`/api/v1/admin/classes/${classRecord.id}/chat`).set(admin.auth);
    expect(adminView.status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: 'class_chat.view' } })).toBe(2);
  });
});
