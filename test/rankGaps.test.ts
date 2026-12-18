import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { config } from '../src/config.js';
import { prisma } from '../src/db.js';
import { promoteIfAdminEmail } from '../src/lib/adminEmails.js';
import { makeProject, makeUser } from './factories.js';
import { resetDb } from './helpers.js';

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const api = '/api/v1/admin';
type Auth = { Authorization: string };

const staff = async () => ({
  owner: await makeUser({ role: 'admin', email: config.superAdminEmail }),
  admin: await makeUser({ role: 'admin' }),
  mod: await makeUser({ role: 'moderator' }),
  member: await makeUser(),
});

describe('new seasons', () => {
  const start = (auth: Auth) => request(app).post(`${api}/seasons/start`).set(auth).send({ confirm: true });

  it('can only be started by the super admin', async () => {
    const { owner, admin } = await staff();
    expect((await start(admin.auth)).status).toBe(403);
    expect((await start(owner.auth)).status).toBe(201);
  });

  it('is flagged on the signed-in profile so screens can hide the control', async () => {
    const { owner, admin } = await staff();
    const me = async (auth: Auth) => (await request(app).get('/api/v1/users/me').set(auth)).body.is_super_admin;
    expect(await me(owner.auth)).toBe(true);
    expect(await me(admin.auth)).toBe(false);
  });
});

describe('dismissing reports', () => {
  const report = (reporter_id: string, target_user_id: string) =>
    prisma.report.create({ data: { reporter_id, target_type: 'user', target_id: target_user_id, target_user_id, reason: 'spam' } });
  const dismiss = (auth: Auth, id: string) => request(app).post(`${api}/reports/${id}/resolve`).set(auth).send({ action: 'dismiss' });

  it('is refused on reports about yourself or someone above, and allowed for the super admin', async () => {
    const { owner, admin, mod, member } = await staff();
    const aboutAdmin = await report(member.user.id, admin.user.id);
    const aboutMod = await report(member.user.id, mod.user.id);
    const aboutOwner = await report(member.user.id, owner.user.id);
    expect((await dismiss(mod.auth, aboutAdmin.id)).status).toBe(403);
    expect((await dismiss(mod.auth, aboutMod.id)).status).toBe(403);
    expect((await dismiss(admin.auth, aboutOwner.id)).status).toBe(403);
    expect(await prisma.report.count({ where: { status: 'open' } })).toBe(3);
    expect((await dismiss(owner.auth, aboutAdmin.id)).status).toBe(200);
    expect((await dismiss(owner.auth, aboutOwner.id)).status).toBe(200);
  });

  it('says on each queued report what the viewer may do', async () => {
    const { admin, mod, member } = await staff();
    await report(member.user.id, admin.user.id);
    const res = await request(app).get(`${api}/reports`).set(mod.auth);
    expect(res.body.items[0]).toMatchObject({ can_act: false, can_dismiss: false });
  });
});

describe('undoing what someone higher did', () => {
  const suspend = (auth: Auth, id: string, days: number) => request(app).post(`${api}/users/${id}/suspend`).set(auth).send({ days, reason: 'testing rank' });
  const unsuspend = (auth: Auth, id: string) => request(app).post(`${api}/users/${id}/unsuspend`).set(auth);
  const until = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).suspended_until;

  it('does not let a moderator lift or shorten an admin suspension', async () => {
    const { admin, mod, member } = await staff();
    expect((await suspend(admin.auth, member.user.id, 30)).status).toBe(200);
    const set = await until(member.user.id);
    expect((await unsuspend(mod.auth, member.user.id)).status).toBe(403);
    expect((await suspend(mod.auth, member.user.id, 1)).status).toBe(403);
    expect(await until(member.user.id)).toEqual(set);
    expect((await unsuspend(admin.auth, member.user.id)).status).toBe(200);
    expect((await suspend(mod.auth, member.user.id, 1)).status).toBe(200);
  });

  it('does not let a moderator restore content an admin removed', async () => {
    const { admin, mod, member } = await staff();
    const lab = await makeProject(member.user.id);
    const act = (auth: Auth, action: 'hide' | 'restore') => request(app).post(`${api}/moderation/lab/${lab.id}/${action}`).set(auth);
    expect((await act(admin.auth, 'hide')).status).toBe(200);
    expect((await act(mod.auth, 'restore')).status).toBe(403);
    expect((await act(admin.auth, 'restore')).status).toBe(200);
    // Once restored, the earlier removal no longer binds anyone.
    expect((await act(mod.auth, 'hide')).status).toBe(200);
    expect((await act(mod.auth, 'restore')).status).toBe(200);
  });
});

describe('labs', () => {
  it('does not let a lab owner remove an admin or delete their update', async () => {
    const { admin, member } = await staff();
    const lab = await makeProject(member.user.id);
    await prisma.labMember.createMany({ data: [{ lab_id: lab.id, user_id: member.user.id, role: 'owner' }, { lab_id: lab.id, user_id: admin.user.id }] });
    const update = await prisma.labUpdate.create({ data: { lab_id: lab.id, author_id: admin.user.id, title: 'Note', body: 'admin note' } });
    const del = (path: string) => request(app).delete(`/api/v1/projects/${lab.id}${path}`).set(member.auth);
    expect((await del(`/members/${admin.user.username}`)).status).toBe(403);
    expect((await del(`/updates/${update.id}`)).status).toBe(403);
    expect(await prisma.labMember.count({ where: { lab_id: lab.id } })).toBe(2);
    // Leaving on your own is still allowed.
    expect((await request(app).delete(`/api/v1/projects/${lab.id}/members/${admin.user.username}`).set(admin.auth)).status).toBe(200);
  });
});

describe('automatic admins', () => {
  it('does not restore admin to a listed address after the super admin removed it', async () => {
    const { owner } = await staff();
    const listed = await makeUser({ email: 'listed@example.com' });
    const before = config.adminEmails.slice();
    config.adminEmails.push('listed@example.com');
    try {
      expect(await promoteIfAdminEmail(listed.user)).toBe(true);
      const demoted = await request(app).post(`${api}/users/${listed.user.id}/role`).set(owner.auth).send({ role: 'member' });
      expect(demoted.status).toBe(200);
      const fresh = await prisma.user.findUniqueOrThrow({ where: { id: listed.user.id } });
      expect(await promoteIfAdminEmail(fresh)).toBe(false);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: listed.user.id } })).role).toBe('member');
    } finally {
      config.adminEmails.splice(0, config.adminEmails.length, ...before);
    }
  });
});
