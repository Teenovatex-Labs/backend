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
  return { admin, response, token: mocks.sendAccessInvitation.mock.calls.at(-1)?.[2] };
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

  it('keeps tutor candidates in pending approval on email verification until vetting and two-admin approval', async () => {
    const { admin, response, token } = await createInvitation();
    expect(response.status).toBe(201);
    expect(response.body.approval_id).toBeTruthy();

    const registered = await request(app).post('/api/v1/auth/register').send(signup('invitee@example.com', token!));
    expect(registered.status).toBe(201);
    const pending = await prisma.user.findUniqueOrThrow({ where: { email: 'invitee@example.com' } });
    expect(pending.role).toBe('member');
    expect(pending.email_verified).toBe(false);

    const code = mocks.sendVerificationEmail.mock.calls[0]?.[1];
    expect((await request(app).post('/api/v1/auth/verify-email').send({ email: pending.email, code })).status).toBe(200);

    const accepted = await prisma.user.findUniqueOrThrow({ where: { id: pending.id } });
    expect(accepted.role).toBe('member');
    expect(accepted.email_verified).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: 'access.accept', target_id: accepted.id } })).toBe(1);

    const accessList = await request(app).get('/api/v1/admin/access').set(admin.auth);
    expect(accessList.body.items.some((u: { id: string }) => u.id === accepted.id)).toBe(false);
    expect(accessList.body.pending_approvals).toContainEqual(
      expect.objectContaining({ id: response.body.approval_id, user_id: accepted.id, target_role: 'tutor', status: 'pending' })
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

  it('keeps a Google-invited partner pending until two-admin approval', async () => {
    const { response, token } = await createInvitation('google@example.com', 'partner');
    expect(response.status).toBe(201);
    const accepted = await request(app).post('/api/v1/auth/google').send({ id_token: 'google-sub|google@example.com', invite_token: token });
    expect(accepted.status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'google@example.com' } });
    expect(user.role).toBe('member');
    expect(user.email_verified).toBe(true);
    expect(await prisma.partnerProfile.findUnique({ where: { user_id: user.id } })).toBeNull();
    expect(await prisma.roleApprovalRequest.findFirst({ where: { user_id: user.id, target_role: 'partner', status: 'pending' } })).not.toBeNull();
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

const validVetting = (overrides: Record<string, unknown> = {}) => ({
  photo_id: { type: 'passport', checked_at: '2026-12-01' },
  references: [
    { name: 'Ada Lovelace', relationship: 'Department Chair', contact: 'ada@example.org', is_adult: true },
    { name: 'Grace Hopper', relationship: 'Mentor', contact: 'grace@example.org', is_adult: true },
  ],
  code_of_conduct: { accepted: true, accepted_at: '2026-12-01' },
  ...overrides,
});

const acceptTutorInvite = async (email: string, birth_date = '1990-05-10') => {
  const { admin, response, token } = await createInvitation(email, 'tutor');
  expect(response.status).toBe(201);
  await request(app).post('/api/v1/auth/register').send({ ...signup(email, token!), birth_date });
  const code = mocks.sendVerificationEmail.mock.calls.at(-1)?.[1];
  await request(app).post('/api/v1/auth/verify-email').send({ email, code });
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  return { admin, approvalId: response.body.approval_id as string, user };
};

describe('tutor two-admin approval and vetting checks', () => {
  it('completes the happy path: vetting recorded, first approval, second different admin approval, role applied, and every step audited', async () => {
    const { admin: admin1, approvalId, user } = await acceptTutorInvite('tutor-happy@example.com');
    const admin2 = await makeUser({ role: 'admin' });

    expect(user.role).toBe('member');

    const vetted = await request(app)
      .put(`/api/v1/admin/access/approvals/${approvalId}/vetting`)
      .set(admin1.auth)
      .send(validVetting({ police_clearance: { checked_at: '2026-12-01', note: 'Clean DBS check' } }));
    expect(vetted.status).toBe(200);
    expect(vetted.body.vetting).toMatchObject({
      photo_id: { type: 'passport', checked_by: admin1.user.id },
      code_of_conduct: { accepted: true },
      police_clearance: { checked: true, note: 'Clean DBS check' },
      recorded_by: admin1.user.id,
    });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe('member');

    const first = await request(app).post(`/api/v1/admin/access/approvals/${approvalId}/approve`).set(admin1.auth);
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('first_approved');
    expect(first.body.first_approved_by).toBe(admin1.user.id);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe('member');

    const second = await request(app).post(`/api/v1/admin/access/approvals/${approvalId}/approve`).set(admin2.auth);
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('approved');
    expect(second.body.second_approved_by).toBe(admin2.user.id);
    expect(second.body.applied_at).toBeTruthy();

    const promoted = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(promoted.role).toBe('tutor');

    const audits = await prisma.auditLog.findMany({ orderBy: { created_at: 'asc' } });
    const actions = audits.map((entry) => entry.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'access.invite',
        'access.accept',
        'role_approval.vetting_recorded',
        'role_approval.first_approve',
        'role_approval.second_approve',
        'role_approval.apply',
      ])
    );
    const vettingAudit = audits.find((entry) => entry.action === 'role_approval.vetting_recorded');
    expect(JSON.stringify(vettingAudit?.meta)).not.toMatch(/ada@example\.org|Ada Lovelace|Clean DBS check/);
  });

  it('rejects approval when vetting checks have not been recorded', async () => {
    const { admin, approvalId, user } = await acceptTutorInvite('no-vetting@example.com');
    const res = await request(app).post(`/api/v1/admin/access/approvals/${approvalId}/approve`).set(admin.auth);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('VETTING_REQUIRED');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe('member');
  });

  it('prevents the same admin from approving twice and blocks the vetting admin from giving the second approval', async () => {
    const { admin: admin1, approvalId, user } = await acceptTutorInvite('same-admin@example.com');
    const admin2 = await makeUser({ role: 'admin' });
    const admin3 = await makeUser({ role: 'admin' });

    await request(app).put(`/api/v1/admin/access/approvals/${approvalId}/vetting`).set(admin1.auth).send(validVetting());
    await request(app).post(`/api/v1/admin/access/approvals/${approvalId}/approve`).set(admin2.auth);

    const sameApprover = await request(app).post(`/api/v1/admin/access/approvals/${approvalId}/approve`).set(admin2.auth);
    expect(sameApprover.status).toBe(403);
    expect(sameApprover.body.code).toBe('SECOND_ADMIN_REQUIRED');

    const vetterAsSecond = await request(app).post(`/api/v1/admin/access/approvals/${approvalId}/approve`).set(admin1.auth);
    expect(vetterAsSecond.status).toBe(403);
    expect(vetterAsSecond.body.code).toBe('SECOND_ADMIN_REQUIRED');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe('member');

    const validSecond = await request(app).post(`/api/v1/admin/access/approvals/${approvalId}/approve`).set(admin3.auth);
    expect(validSecond.status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe('tutor');
  });

  it('validates vetting fields: no ID image/copy, two references with at least one adult, and code of conduct acceptance', async () => {
    const { admin, approvalId } = await acceptTutorInvite('vetting-validation@example.com');

    const withImage = await request(app)
      .put(`/api/v1/admin/access/approvals/${approvalId}/vetting`)
      .set(admin.auth)
      .send(validVetting({ photo_id: { type: 'https://cdn.example.com/id.png', checked_at: '2026-12-01' } }));
    expect(withImage.status).toBe(400);

    const withExtraField = await request(app)
      .put(`/api/v1/admin/access/approvals/${approvalId}/vetting`)
      .set(admin.auth)
      .send(validVetting({ photo_id: { type: 'passport', checked_at: '2026-12-01', image_url: 'https://x.test/id.jpg' } }));
    expect(withExtraField.status).toBe(400);

    const oneRef = await request(app)
      .put(`/api/v1/admin/access/approvals/${approvalId}/vetting`)
      .set(admin.auth)
      .send(validVetting({ references: [{ name: 'Ada Lovelace', relationship: 'Coach', contact: 'ada@example.org', is_adult: true }] }));
    expect(oneRef.status).toBe(400);

    const noAdultRef = await request(app)
      .put(`/api/v1/admin/access/approvals/${approvalId}/vetting`)
      .set(admin.auth)
      .send(
        validVetting({
          references: [
            { name: 'Peer One', relationship: 'Classmate', contact: 'p1@example.org', is_adult: false },
            { name: 'Peer Two', relationship: 'Teammate', contact: 'p2@example.org', is_adult: false },
          ],
        })
      );
    expect(noAdultRef.status).toBe(400);

    const noConduct = await request(app)
      .put(`/api/v1/admin/access/approvals/${approvalId}/vetting`)
      .set(admin.auth)
      .send(validVetting({ code_of_conduct: { accepted: false } }));
    expect(noConduct.status).toBe(400);
  });

  it('enforces police clearance rules: optional for 18+ tutors, rejected for under-18 or unknown-age candidates', async () => {
    const minorBirthDate = new Date(Date.now() - 16 * 365.25 * 86_400_000).toISOString().slice(0, 10);
    const { admin: admin1, approvalId: minorApprovalId, user: minorUser } = await acceptTutorInvite('minor-tutor@example.com', minorBirthDate);
    const admin2 = await makeUser({ role: 'admin' });

    const minorWithPolice = await request(app)
      .put(`/api/v1/admin/access/approvals/${minorApprovalId}/vetting`)
      .set(admin1.auth)
      .send(validVetting({ police_clearance: { checked_at: '2026-12-01' } }));
    expect(minorWithPolice.status).toBe(422);
    expect(minorWithPolice.body.code).toBe('POLICE_CLEARANCE_NOT_ELIGIBLE');

    // Optional: omitting police clearance lets an under-18 or 18+ tutor proceed cleanly.
    const minorWithoutPolice = await request(app)
      .put(`/api/v1/admin/access/approvals/${minorApprovalId}/vetting`)
      .set(admin1.auth)
      .send(validVetting());
    expect(minorWithoutPolice.status).toBe(200);
    await request(app).post(`/api/v1/admin/access/approvals/${minorApprovalId}/approve`).set(admin1.auth);
    const minorApproved = await request(app).post(`/api/v1/admin/access/approvals/${minorApprovalId}/approve`).set(admin2.auth);
    expect(minorApproved.status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: minorUser.id } })).role).toBe('tutor');

    // Google signup without confirmed birth_date cannot record police clearance until age is confirmed.
    const { admin: admin3, response, token } = await createInvitation('google-tutor@example.com', 'tutor');
    await request(app).post('/api/v1/auth/google').send({ id_token: 'google-sub-tutor|google-tutor@example.com', invite_token: token });
    const googleUser = await prisma.user.findUniqueOrThrow({ where: { email: 'google-tutor@example.com' } });
    expect(googleUser.role).toBe('member');

    const unknownAgePolice = await request(app)
      .put(`/api/v1/admin/access/approvals/${response.body.approval_id}/vetting`)
      .set(admin3.auth)
      .send(validVetting({ police_clearance: { checked_at: '2026-12-01' } }));
    expect(unknownAgePolice.status).toBe(422);
    expect(unknownAgePolice.body.code).toBe('AGE_UNKNOWN');
  });

  it('handles rejection, re-approval attempts, self-approval, permissions, and concurrent second approvals', async () => {
    const { admin: admin1, approvalId: rejectId, user: rejectedUser } = await acceptTutorInvite('reject-tutor@example.com');
    const admin2 = await makeUser({ role: 'admin' });
    const admin3 = await makeUser({ role: 'admin' });
    const mod = await makeUser({ role: 'moderator' });
    const member = await makeUser();

    // Permissions on approval endpoints
    expect((await request(app).get('/api/v1/admin/access/approvals')).status).toBe(401);
    expect((await request(app).get('/api/v1/admin/access/approvals').set(mod.auth)).status).toBe(403);
    expect((await request(app).put(`/api/v1/admin/access/approvals/${rejectId}/vetting`).set(member.auth).send(validVetting())).status).toBe(403);
    expect((await request(app).post(`/api/v1/admin/access/approvals/${rejectId}/approve`).set(mod.auth)).status).toBe(403);
    expect((await request(app).post(`/api/v1/admin/access/approvals/${rejectId}/reject`).set(mod.auth).send({ reason: 'Denied' })).status).toBe(403);

    // Rejection works and blocks subsequent approval
    const rejected = await request(app)
      .post(`/api/v1/admin/access/approvals/${rejectId}/reject`)
      .set(admin1.auth)
      .send({ reason: 'Incomplete reference verification' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe('rejected');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: rejectedUser.id } })).role).toBe('member');
    expect(await prisma.auditLog.count({ where: { action: 'role_approval.reject', target_id: rejectId } })).toBe(1);

    const approveRejected = await request(app).post(`/api/v1/admin/access/approvals/${rejectId}/approve`).set(admin2.auth);
    expect(approveRejected.status).toBe(409);
    expect(approveRejected.body.code).toBe('BAD_STATE');

    // Concurrent second approval clicks and re-approving an already-approved request
    const { admin: cAdmin1, approvalId: concurrentId, user: concurrentUser } = await acceptTutorInvite('concurrent@example.com');
    await request(app).put(`/api/v1/admin/access/approvals/${concurrentId}/vetting`).set(cAdmin1.auth).send(validVetting());
    await request(app).post(`/api/v1/admin/access/approvals/${concurrentId}/approve`).set(cAdmin1.auth);

    const [r1, r2] = await Promise.all([
      request(app).post(`/api/v1/admin/access/approvals/${concurrentId}/approve`).set(admin2.auth),
      request(app).post(`/api/v1/admin/access/approvals/${concurrentId}/approve`).set(admin3.auth),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: concurrentUser.id } })).role).toBe('tutor');
    expect(await prisma.auditLog.count({ where: { action: 'role_approval.second_approve', target_id: concurrentId } })).toBe(1);

    const reapprove = await request(app).post(`/api/v1/admin/access/approvals/${concurrentId}/approve`).set(admin2.auth);
    expect(reapprove.status).toBe(409);
    expect(reapprove.body.code).toBe('ALREADY_APPROVED');

    // Self-vetting / self-approval on an existing verified admin user
    const candidateAdmin = await makeUser({ birth_date: new Date('1990-01-01T00:00:00.000Z') });
    const createdReq = await request(app)
      .post('/api/v1/admin/access/approvals')
      .set(admin1.auth)
      .send({ user_id: candidateAdmin.user.id, role: 'tutor' });
    expect(createdReq.status).toBe(201);
    // Promoted after the request: asking to lower an admin is refused outright (test/rank.test.ts).
    await prisma.user.update({ where: { id: candidateAdmin.user.id }, data: { role: 'admin' } });
    const selfVet = await request(app)
      .put(`/api/v1/admin/access/approvals/${createdReq.body.id}/vetting`)
      .set(candidateAdmin.auth)
      .send(validVetting());
    expect(selfVet.status).toBe(403);
    expect(selfVet.body.code).toBe('SELF_VETTING_FORBIDDEN');
  });

  it('supports promoting an existing verified member and pre-approving before verified invite acceptance', async () => {
    const admin1 = await makeUser({ role: 'admin' });
    const admin2 = await makeUser({ role: 'admin' });
    const existingMember = await makeUser({ birth_date: new Date('1995-03-15T00:00:00.000Z') });

    const created = await request(app)
      .post('/api/v1/admin/access/approvals')
      .set(admin1.auth)
      .send({ user_id: existingMember.user.id, role: 'tutor' });
    expect(created.status).toBe(201);
    const approvalId = created.body.id as string;

    await request(app).put(`/api/v1/admin/access/approvals/${approvalId}/vetting`).set(admin1.auth).send(validVetting());
    await request(app).post(`/api/v1/admin/access/approvals/${approvalId}/approve`).set(admin1.auth);
    await request(app).post(`/api/v1/admin/access/approvals/${approvalId}/approve`).set(admin2.auth);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: existingMember.user.id } })).role).toBe('tutor');

    // Pre-approved invite: role still applies only when the invite is accepted with a verified email.
    const inviteRes = await request(app)
      .post('/api/v1/admin/access/invites')
      .set(admin1.auth)
      .send({ email: 'preapproved@example.com', role: 'tutor' });
    const token = mocks.sendAccessInvitation.mock.calls.at(-1)?.[2];
    const preId = inviteRes.body.approval_id as string;
    await request(app).put(`/api/v1/admin/access/approvals/${preId}/vetting`).set(admin1.auth).send(validVetting());
    await request(app).post(`/api/v1/admin/access/approvals/${preId}/approve`).set(admin1.auth);
    const preApproved = await request(app).post(`/api/v1/admin/access/approvals/${preId}/approve`).set(admin2.auth);
    expect(preApproved.status).toBe(200);
    expect(preApproved.body.status).toBe('approved');
    expect(preApproved.body.applied_at).toBeNull();

    await request(app).post('/api/v1/auth/register').send(signup('preapproved@example.com', token!));
    const code = mocks.sendVerificationEmail.mock.calls.at(-1)?.[1];
    const beforeVerify = await prisma.user.findUniqueOrThrow({ where: { email: 'preapproved@example.com' } });
    expect(beforeVerify.role).toBe('member');

    await request(app).post('/api/v1/auth/verify-email').send({ email: 'preapproved@example.com', code });
    const afterVerify = await prisma.user.findUniqueOrThrow({ where: { email: 'preapproved@example.com' } });
    expect(afterVerify.role).toBe('tutor');
    expect((await prisma.roleApprovalRequest.findUniqueOrThrow({ where: { id: preId } })).applied_at).not.toBeNull();
  });
});
