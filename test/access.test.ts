import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendAccessInvitation: vi.fn(async (_email: string, _role: 'tutor' | 'partner', _token: string, _days: number) => {}),
  sendVerificationEmail: vi.fn(async (_email: string, _code: string) => {}),
  sendPasswordResetEmail: vi.fn(async (_email: string, _code: string, _token: string) => {}),
}));

vi.mock('../src/lib/accessEmail.js', () => ({ sendAccessInvitation: mocks.sendAccessInvitation }));
vi.mock('../src/lib/resend.js', () => ({
  sendVerificationEmail: mocks.sendVerificationEmail,
  sendPasswordResetEmail: mocks.sendPasswordResetEmail,
  send: vi.fn(),
}));
vi.mock('google-auth-library', () => ({
  OAuth2Client: class {
    async verifyIdToken({ idToken }: { idToken: string }) {
      const [sub, email] = idToken.split('|');
      return { getPayload: () => ({ sub, email, email_verified: true, name: 'Invited User' }) };
    }
  },
}));

import { app } from '../src/app.js';
import { config } from '../src/config.js';
import { prisma } from '../src/db.js';
import { checkInvitation } from '../src/lib/invitations.js';
import { newInvitation } from '../src/lib/admissions.js';
import { makeUser } from './factories.js';
import { resetDb } from './helpers.js';

beforeEach(async () => {
  await resetDb();
  mocks.sendAccessInvitation.mockReset();
  mocks.sendVerificationEmail.mockReset();
  mocks.sendPasswordResetEmail.mockReset();
  config.requireInvitation = true;
  config.googleClientId = 'test-client';
});
afterAll(async () => {
  config.requireInvitation = false;
  config.googleClientId = undefined;
  await prisma.$disconnect();
});

const signup = (email: string, invite_token: string) => ({
  full_name: 'Taylor Tutor',
  username: `t_${Math.random().toString(36).slice(2, 9)}`,
  email,
  password: 'Sup3rSecret',
  birth_date: '1988-05-10',
  invite_token,
});

const createInvitation = async (email = 'invitee@example.com', role: 'tutor' | 'partner' = 'tutor') => {
  const admin = await makeUser({ role: 'admin' });
  const response = await request(app).post('/api/v1/admin/access/invites').set(admin.auth).send({ email, role });
  return { admin, response, token: mocks.sendAccessInvitation.mock.calls[0]?.[2] };
};

describe('admin access invitations', () => {
  it('lets only admins list access and create invitations', async () => {
    const admin = await makeUser({ role: 'admin' });
    const moderator = await makeUser({ role: 'moderator' });
    expect((await request(app).get('/api/v1/admin/access')).status).toBe(401);
    expect((await request(app).get('/api/v1/admin/access').set(moderator.auth)).status).toBe(403);
    expect((await request(app).post('/api/v1/admin/access/invites').set(moderator.auth).send({ email: 'x@example.com', role: 'tutor' })).status).toBe(403);
    expect((await request(app).get('/api/v1/admin/access').set(admin.auth)).status).toBe(200);
  });

  it('sends and audits a hashed, expiring invite without returning its token', async () => {
    const { admin, response, token } = await createInvitation('  TUTOR@Example.com  ', 'tutor');
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ email: 'tutor@example.com', role: 'tutor', status: 'pending' });
    expect(response.body.token).toBeUndefined();
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    const invitation = await prisma.invitation.findUniqueOrThrow({ where: { id: response.body.id } });
    expect(invitation).toMatchObject({ email: 'tutor@example.com', source: 'admin', role: 'tutor' });
    expect(invitation.token_hash).not.toBe(token);
    expect(invitation.expires_at.getTime()).toBeGreaterThan(Date.now() + 13 * 86400000);
    expect(await prisma.auditLog.count({ where: { actor_id: admin.user.id, action: 'access.invite', target_id: invitation.id } })).toBe(1);
  });

  it('rejects invalid roles, verified accounts, and duplicate pending invitations', async () => {
    const admin = await makeUser({ role: 'admin' });
    const verified = await makeUser({ email: 'existing@example.com', email_verified: true });
    expect((await request(app).post('/api/v1/admin/access/invites').set(admin.auth).send({ email: 'x@example.com', role: 'admin' })).status).toBe(400);
    expect((await request(app).post('/api/v1/admin/access/invites').set(admin.auth).send({ email: verified.user.email, role: 'tutor' })).body.code).toBe('ACCOUNT_EXISTS');
    const first = await request(app).post('/api/v1/admin/access/invites').set(admin.auth).send({ email: 'same@example.com', role: 'tutor' });
    const second = await request(app).post('/api/v1/admin/access/invites').set(admin.auth).send({ email: 'same@example.com', role: 'partner' });
    expect(first.status).toBe(201);
    expect(second.body.code).toBe('INVITE_EXISTS');
  });

  it('revokes an unused invite and audits it', async () => {
    const { admin, response } = await createInvitation();
    const revoked = await request(app).delete(`/api/v1/admin/access/invites/${response.body.id}`).set(admin.auth);
    expect(revoked.status).toBe(200);
    expect((await prisma.invitation.findUniqueOrThrow({ where: { id: response.body.id } })).revoked_at).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { action: 'access.revoke', target_id: response.body.id } })).toBe(1);
    expect((await request(app).delete(`/api/v1/admin/access/invites/${response.body.id}`).set(admin.auth)).status).toBe(409);
  });

  it('revokes an invitation and reports failure when email delivery fails', async () => {
    const admin = await makeUser({ role: 'admin' });
    mocks.sendAccessInvitation.mockRejectedValueOnce(new Error('mail unavailable'));
    const response = await request(app).post('/api/v1/admin/access/invites').set(admin.auth).send({ email: 'mail-fail@example.com', role: 'partner' });
    expect(response.status).toBe(502);
    expect(response.body.code).toBe('EMAIL_FAILED');
    const invitation = await prisma.invitation.findFirstOrThrow({ where: { email: 'mail-fail@example.com' } });
    expect(invitation.revoked_at).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { action: 'access.revoke', target_id: invitation.id } })).toBe(1);
  });

  it('applies the role only after the invited email is verified and records acceptance', async () => {
    const { admin, response, token } = await createInvitation();
    expect(response.status).toBe(201);
    const registered = await request(app).post('/api/v1/auth/register').send(signup('invitee@example.com', token!));
    expect(registered.status).toBe(201);
    const pending = await prisma.user.findUniqueOrThrow({ where: { email: 'invitee@example.com' } });
    expect(pending.role).toBe('member');
    expect(pending.email_verified).toBe(false);
    const code = mocks.sendVerificationEmail.mock.calls[0]?.[1];
    expect((await request(app).post('/api/v1/auth/verify-email').send({ email: pending.email, code })).status).toBe(200);
    const accepted = await prisma.user.findUniqueOrThrow({ where: { id: pending.id } });
    expect(accepted.role).toBe('tutor');
    expect(accepted.email_verified).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: 'access.accept', target_id: accepted.id } })).toBe(1);
    expect((await request(app).get('/api/v1/admin/access').set(admin.auth)).body.items).toContainEqual(
      expect.objectContaining({ id: accepted.id, role: 'tutor', status: 'active' })
    );
  });

  it('rejects a wrong email, expired invite and reuse of a consumed token', async () => {
    const { response, token } = await createInvitation();
    expect((await request(app).post('/api/v1/auth/register').send(signup('other@example.com', token!))).body.code).toBe('INVITE_EMAIL_MISMATCH');
    await request(app).post('/api/v1/auth/register').send(signup('invitee@example.com', token!));
    const used = await checkInvitation(token, 'invitee@example.com');
    expect(used).toEqual({ problem: 'INVITE_USED' });

    const expired = newInvitation();
    await prisma.invitation.create({
      data: { token_hash: expired.hash, email: 'expired@example.com', role: 'partner', source: 'admin', expires_at: new Date(Date.now() - 1000) },
    });
    expect((await request(app).post('/api/v1/auth/register').send(signup('expired@example.com', expired.token))).body.code).toBe('INVITE_INVALID');
    expect(response.status).toBe(201);
  });

  it('accepts a verified Google invitation and audits the assigned role', async () => {
    const { response, token } = await createInvitation('google@example.com', 'partner');
    expect(response.status).toBe(201);
    const accepted = await request(app).post('/api/v1/auth/google').send({ id_token: 'google-sub|google@example.com', invite_token: token });
    expect(accepted.status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'google@example.com' } });
    expect(user.role).toBe('partner');
    expect(user.email_verified).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: 'access.accept', target_id: user.id } })).toBe(1);
  });

  it('does not grant staff access to a removed account', async () => {
    const { response, token } = await createInvitation('removed@example.com');
    expect(response.status).toBe(201);
    const { user } = await makeUser({ email: 'removed@example.com', email_verified: false, membership_status: 'removed' });
    const registered = await request(app).post('/api/v1/auth/register').send(signup(user.email, token!));
    expect(registered.status).toBe(201);
    const code = mocks.sendVerificationEmail.mock.calls[0]?.[1];
    expect((await request(app).post('/api/v1/auth/verify-email').send({ email: user.email, code })).body.code).toBe('ACCOUNT_REMOVED');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe('member');
    expect(await prisma.auditLog.count({ where: { action: 'access.accept', target_id: user.id } })).toBe(0);
  });
});
