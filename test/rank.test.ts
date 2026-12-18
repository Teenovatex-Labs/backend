import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { config } from '../src/config.js';
import { prisma } from '../src/db.js';
import { promoteIfAdminEmail } from '../src/lib/adminEmails.js';
import { makeUser } from './factories.js';
import { resetDb } from './helpers.js';

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const api = '/api/v1/admin';

const staff = async () => ({
  owner: await makeUser({ role: 'admin', email: config.superAdminEmail, username: 'Anasmasama' }),
  admin: await makeUser({ role: 'admin' }),
  peer: await makeUser({ role: 'admin' }),
  mod: await makeUser({ role: 'moderator' }),
  member: await makeUser(),
});

type Auth = { Authorization: string };

/** Every way one account can change another. */
const accountActions: [string, (auth: Auth, id: string) => request.Test][] = [
  ['suspend', (a, id) => request(app).post(`${api}/users/${id}/suspend`).set(a).send({ days: 3, reason: 'testing rank' })],
  ['unsuspend', (a, id) => request(app).post(`${api}/users/${id}/unsuspend`).set(a)],
  ['role change', (a, id) => request(app).post(`${api}/users/${id}/role`).set(a).send({ role: 'member' })],
  ['membership status', (a, id) => request(app).post(`${api}/members/${id}/status`).set(a).send({ status: 'removed', reason: 'testing rank' })],
  ['inactivity review', (a, id) => request(app).post(`${api}/members/${id}/inactivity-review`).set(a).send({ reason: 'testing rank' })],
  ['review decision', (a, id) => request(app).post(`${api}/members/${id}/inactivity-review/decide`).set(a).send({ decision: 'alumni', reason: 'testing rank' })],
  ['safeguarding clearance', (a, id) => request(app).post(`${api}/members/${id}/safeguarding-clearance`).set(a).send({ cleared: false })],
  ['onboarding extension', (a, id) => request(app).post(`${api}/onboarding/${id}/extend`).set(a).send({ days: 3, reason: 'testing rank' })],
];

const snapshot = (id: string) =>
  prisma.user.findUniqueOrThrow({
    where: { id },
    select: { role: true, membership_status: true, suspended_until: true, safeguarding_cleared_at: true, onboarding_due_at: true },
  });

describe.each(accountActions)('%s', (_name, act) => {
  it('is refused on anyone at or above the actor, and on the super admin', async () => {
    const { owner, admin, peer, mod } = await staff();
    const before = await Promise.all([snapshot(owner.user.id), snapshot(peer.user.id)]);
    for (const [actor, target] of [[admin, owner], [admin, peer], [mod, admin], [mod, owner]] as const) {
      expect((await act(actor.auth, target.user.id)).status).toBe(403);
    }
    expect(await Promise.all([snapshot(owner.user.id), snapshot(peer.user.id)])).toEqual(before);
  });
});

describe('the super admin', () => {
  it('can change, suspend and remove an admin', async () => {
    const { owner, admin } = await staff();
    const id = admin.user.id;
    expect((await accountActions[0]![1](owner.auth, id)).status).toBe(200);
    expect((await accountActions[2]![1](owner.auth, id)).status).toBe(200);
    expect((await accountActions[3]![1](owner.auth, id)).status).toBe(200);
    expect(await snapshot(id)).toMatchObject({ role: 'member', membership_status: 'removed' });
  });

  it('is only recognised once the email is verified', async () => {
    const impostor = await makeUser({ role: 'admin', email: config.superAdminEmail, email_verified: false });
    const admin = await makeUser({ role: 'admin' });
    const res = await request(app).post(`${api}/users/${admin.user.id}/suspend`).set(impostor.auth).send({ days: 1, reason: 'testing rank' });
    expect(res.status).toBe(403);
  });

  it('is made an admin at sign-in without being listed in ADMIN_EMAILS', async () => {
    const { user } = await makeUser({ email: config.superAdminEmail });
    expect(await promoteIfAdminEmail(user)).toBe(true);
    expect((await snapshot(user.id)).role).toBe('admin');
  });
});

describe('lower ranks', () => {
  it('lets an admin act on a moderator, and a moderator on a member only', async () => {
    const { admin, mod, member } = await staff();
    const tutor = await makeUser({ role: 'tutor' });
    const suspend = accountActions[0]![1];
    expect((await suspend(admin.auth, mod.user.id)).status).toBe(200);
    expect((await suspend(mod.auth, member.user.id)).status).toBe(200);
    expect((await suspend(mod.auth, tutor.user.id)).status).toBe(403);
  });
});

describe('role approvals', () => {
  it.each(['admin', 'moderator'] as const)('cannot be used to demote a %s', async (role) => {
    const { admin, owner } = await staff();
    const target = await makeUser({ role });
    for (const id of [target.user.id, owner.user.id]) {
      const res = await request(app).post(`${api}/access/approvals`).set(admin.auth).send({ user_id: id, role: 'tutor' });
      expect(res.status).toBe(409);
    }
    expect(await prisma.roleApprovalRequest.count()).toBe(0);
  });

  it('cannot be applied if the candidate has since been promoted', async () => {
    const { admin, peer } = await staff();
    const third = await makeUser({ role: 'admin' });
    const candidate = await makeUser();
    const created = await request(app).post(`${api}/access/approvals`).set(admin.auth).send({ user_id: candidate.user.id, role: 'tutor' });
    const path = `${api}/access/approvals/${created.body.id}`;
    const now = new Date().toISOString();
    const vetted = await request(app).put(`${path}/vetting`).set(admin.auth).send({
      photo_id: { type: 'passport', checked_at: now },
      references: [
        { name: 'Ada One', relationship: 'teacher', contact: 'ada@example.com', is_adult: true },
        { name: 'Ben Two', relationship: 'coach', contact: 'ben@example.com', is_adult: true },
      ],
      code_of_conduct: { accepted: true },
    });
    expect(vetted.status).toBe(200);
    expect((await request(app).post(`${path}/approve`).set(peer.auth)).status).toBe(200);
    await prisma.user.update({ where: { id: candidate.user.id }, data: { role: 'moderator' } });
    expect((await request(app).post(`${path}/approve`).set(third.auth)).status).toBe(409);
    expect((await snapshot(candidate.user.id)).role).toBe('moderator');
  });
});

describe('content and awards', () => {
  const postBy = async (author_id: string) => {
    const space = await prisma.space.upsert({ where: { slug: 'general' }, update: {}, create: { slug: 'general', name: 'General', description: 'x' } });
    return prisma.post.create({ data: { space_id: space.id, author_id, title: 'Hello', body: 'a post' } });
  };
  const hide = (auth: Auth, id: string) => request(app).post(`${api}/moderation/post/${id}/hide`).set(auth);

  it('cannot be hidden when the author outranks the actor or is a fellow admin', async () => {
    const { owner, admin, peer, mod } = await staff();
    const owners = await postBy(owner.user.id);
    const peers = await postBy(peer.user.id);
    for (const [actor, post] of [[admin, owners], [admin, peers], [mod, owners], [mod, peers]] as const) {
      expect((await hide(actor.auth, post.id)).status).toBe(403);
    }
    expect(await prisma.post.count({ where: { hidden: true } })).toBe(0);
  });

  it('can still be hidden for equal or lower ranks, and by the super admin for anyone', async () => {
    const { owner, admin, mod } = await staff();
    const tutor = await makeUser({ role: 'tutor' });
    const otherMod = await makeUser({ role: 'moderator' });
    expect((await hide(mod.auth, (await postBy(tutor.user.id)).id)).status).toBe(200);
    expect((await hide(mod.auth, (await postBy(otherMod.user.id)).id)).status).toBe(200);
    expect((await hide(owner.auth, (await postBy(admin.user.id)).id)).status).toBe(200);
  });

  it('keeps an admin from awarding or revoking a fellow admin, but not the super admin', async () => {
    const { owner, admin, peer } = await staff();
    const badge = await prisma.badgeDefinition.create({ data: { slug: 'mentor-star', name: 'Star', description: 'x', criteria_text: 'Written criteria', repeatable: true } });
    const award = (auth: Auth, user_id: string) => request(app).post(`${api}/badges/${badge.id}/award`).set(auth).send({ user_id, reason: 'testing rank' });
    expect((await award(admin.auth, peer.user.id)).status).toBe(403);
    const given = await award(owner.auth, peer.user.id);
    expect(given.status).toBe(201);
    const revoked = await request(app).post(`${api}/badge-awards/${given.body.id}/revoke`).set(admin.auth).send({ reason: 'testing rank' });
    expect(revoked.status).toBe(403);
  });
});

describe('member lists', () => {
  it('say which accounts the viewer may act on', async () => {
    const { owner, admin, mod } = await staff();
    const res = await request(app).get(`${api}/users`).set(mod.auth);
    const flags = new Map(res.body.items.map((u: { id: string; can_manage: boolean }) => [u.id, u.can_manage]));
    expect(flags.get(owner.user.id)).toBe(false);
    expect(flags.get(admin.user.id)).toBe(false);
    const asOwner = await request(app).get(`${api}/members`).set(owner.auth);
    expect(asOwner.body.items.find((u: { id: string }) => u.id === admin.user.id).can_manage).toBe(true);
  });
});

describe('indirect routes', () => {
  const image = async (uploader_id: string, data: { status: 'pending' | 'rejected'; reviewed_by?: string }) => {
    const convo = await prisma.conversation.create({ data: { members: { create: [{ user_id: uploader_id }] } } });
    const message = await prisma.message.create({ data: { conversation_id: convo.id, sender_id: uploader_id, body: 'picture', hidden: true } });
    return prisma.messageAttachment.create({ data: { message_id: message.id, uploader_id, public_id: `test/${message.id}`, width: 1, height: 1, ...data } });
  };
  const approve = (auth: Auth, id: string) => request(app).post(`${api}/attachments/${id}/review`).set(auth).send({ action: 'approve' });

  it('does not let a moderator undo a removal made by someone above', async () => {
    const { admin, mod, member } = await staff();
    const rejected = await image(member.user.id, { status: 'rejected', reviewed_by: admin.user.id });
    const owned = await image(admin.user.id, { status: 'pending' });
    const fresh = await image(member.user.id, { status: 'pending' });
    expect((await approve(mod.auth, rejected.id)).status).toBe(403);
    expect((await approve(mod.auth, owned.id)).status).toBe(403);
    expect((await approve(mod.auth, fresh.id)).status).toBe(200);
  });

  it('does not let an image approval undo a report removal made by someone above', async () => {
    const { admin, mod, member } = await staff();
    const att = await image(member.user.id, { status: 'pending' });
    await prisma.report.create({
      data: { reporter_id: admin.user.id, target_type: 'message', target_id: att.message_id, target_user_id: member.user.id, reason: 'spam', status: 'actioned', handled_by: admin.user.id },
    });
    expect((await approve(mod.auth, att.id)).status).toBe(403);
  });

  it('keeps an admin from disqualifying or pairing a fellow admin or the super admin', async () => {
    const { owner, admin, peer, member } = await staff();
    const challenge = await prisma.challenge.create({
      data: { title: 'Challenge', description: 'x', rules: 'x', criteria: [], status: 'open', starts_at: new Date(), ends_at: new Date(Date.now() + 86_400_000), judging_ends_at: new Date(Date.now() + 172_800_000) },
    });
    for (const target of [owner, peer]) {
      const entry = await prisma.challengeEntry.create({ data: { challenge_id: challenge.id, user_id: target.user.id, title: 'Mine', body: 'x' } });
      const res = await request(app).post(`${api}/challenges/${challenge.id}/entries/${entry.id}/disqualify`).set(admin.auth).send({ reason: 'testing rank' });
      expect(res.status).toBe(403);
      const ends_on = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
      const paired = await request(app).post(`${api}/pairings`).set(admin.auth).send({ member_ids: [target.user.id, member.user.id], goal: 'Testing rank rules', ends_on });
      expect(paired.status).toBe(403);
      const existing = await prisma.pairing.create({ data: { kind: 'pair', goal: 'x', status: 'active', ends_on: new Date(ends_on), created_by: owner.user.id, members: { create: [{ user_id: target.user.id }] } } });
      expect((await request(app).post(`${api}/pairings/${existing.id}/close`).set(admin.auth).send({ reason: 'testing rank' })).status).toBe(403);
    }
  });

  it("protects what a higher rank posted or runs, while peers still share it", async () => {
    const { owner, admin, peer, mod } = await staff();
    const announcement = await prisma.announcement.create({ data: { title: 'Owner news', body: 'x', created_by: owner.user.id } });
    const event = await prisma.event.create({ data: { title: 'Owner event', description: 'x', starts_at: new Date(Date.now() + 86_400_000), created_by: owner.user.id } });
    expect((await request(app).delete(`/api/v1/announcements/${announcement.id}`).set(mod.auth)).status).toBe(403);
    expect((await request(app).delete(`/api/v1/announcements/${announcement.id}`).set(admin.auth)).status).toBe(403);
    expect((await request(app).patch(`/api/v1/events/${event.id}`).set(mod.auth).send({ title: 'Changed' })).status).toBe(403);
    expect((await request(app).delete(`/api/v1/events/${event.id}`).set(admin.auth)).status).toBe(403);

    const cls = await prisma.class.create({ data: { tutor_id: owner.user.id, title: 'Owner class', description: 'x', slug: 'owner-class' } });
    expect((await request(app).delete(`/api/v1/tutor/classes/${cls.id}`).set(admin.auth)).status).toBe(403);

    const peers = await prisma.event.create({ data: { title: 'Peer event', description: 'x', starts_at: new Date(Date.now() + 86_400_000), created_by: peer.user.id } });
    expect((await request(app).patch(`/api/v1/events/${peers.id}`).set(admin.auth).send({ title: 'Changed' })).status).toBe(200);
  });

  it("keeps an admin from editing a fellow admin's partner profile", async () => {
    const { admin, peer } = await staff();
    await prisma.partnerProfile.create({ data: { user_id: peer.user.id } });
    const res = await request(app).patch(`/api/v1/admin/partners/${peer.user.id}`).set(admin.auth).send({ organization: 'Changed' });
    expect(res.status).toBe(403);
  });
});
