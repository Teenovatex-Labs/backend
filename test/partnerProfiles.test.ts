import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { prisma } from '../src/db.js';
import { recordAccessAcceptance } from '../src/lib/invitations.js';
import { makeUser } from './factories.js';
import { resetDb } from './helpers.js';

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const validVetting = () => {
  const today = new Date().toISOString().slice(0, 10);
  return {
    photo_id: { type: 'passport', checked_at: today },
    references: [
      { name: 'Ada Lovelace', relationship: 'Mentor', contact: 'ada@example.org', is_adult: true },
      { name: 'Grace Hopper', relationship: 'Colleague', contact: 'grace@example.org', is_adult: true },
    ],
    code_of_conduct: { accepted: true, accepted_at: today },
  };
};

describe('partner profiles and approval', () => {
  it('requires vetting and two admins, applies the partner role, and blocks setRole promotion', async () => {
    const [vettingAdmin, secondAdmin, candidate, directPromotion, existingPartner] = await Promise.all([
      makeUser({ role: 'admin' }),
      makeUser({ role: 'admin' }),
      makeUser(),
      makeUser(),
      makeUser({ role: 'partner' }),
    ]);

    const created = await request(app)
      .post('/api/v1/admin/access/approvals')
      .set(vettingAdmin.auth)
      .send({ user_id: candidate.user.id, role: 'partner' });
    expect(created.status).toBe(201);
    const approvalId = created.body.id as string;
    expect(await prisma.partnerProfile.findUnique({ where: { user_id: candidate.user.id } })).toBeNull();

    await prisma.partnerProfile.create({ data: { user_id: existingPartner.user.id } });
    const existingPartnerApproval = await request(app)
      .post('/api/v1/admin/access/approvals')
      .set(vettingAdmin.auth)
      .send({ user_id: existingPartner.user.id, role: 'partner' });
    expect(existingPartnerApproval.status).toBe(201);

    const missingVetting = await request(app)
      .post(`/api/v1/admin/access/approvals/${approvalId}/approve`)
      .set(vettingAdmin.auth);
    expect(missingVetting.status).toBe(409);
    expect(missingVetting.body.code).toBe('VETTING_REQUIRED');

    await request(app)
      .put(`/api/v1/admin/access/approvals/${approvalId}/vetting`)
      .set(vettingAdmin.auth)
      .send(validVetting());
    const firstApproval = await request(app)
      .post(`/api/v1/admin/access/approvals/${approvalId}/approve`)
      .set(vettingAdmin.auth);
    expect(firstApproval.status).toBe(200);
    expect(firstApproval.body.status).toBe('first_approved');

    const sameAdmin = await request(app)
      .post(`/api/v1/admin/access/approvals/${approvalId}/approve`)
      .set(vettingAdmin.auth);
    expect(sameAdmin.status).toBe(403);
    expect(sameAdmin.body.code).toBe('SECOND_ADMIN_REQUIRED');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: candidate.user.id } })).role).toBe('member');
    expect(await prisma.partnerProfile.findUnique({ where: { user_id: candidate.user.id } })).toBeNull();

    const secondApproval = await request(app)
      .post(`/api/v1/admin/access/approvals/${approvalId}/approve`)
      .set(secondAdmin.auth);
    expect(secondApproval.status).toBe(200);
    expect(secondApproval.body.status).toBe('approved');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: candidate.user.id } })).role).toBe('partner');
    expect(await prisma.partnerProfile.findUniqueOrThrow({ where: { user_id: candidate.user.id } })).toMatchObject({
      approved_by: secondAdmin.user.id,
    });

    const setRole = await request(app)
      .post(`/api/v1/admin/users/${directPromotion.user.id}/role`)
      .set(vettingAdmin.auth)
      .send({ role: 'partner' });
    expect(setRole.status).toBe(409);
    expect(setRole.body.code).toBe('VETTING_REQUIRED');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: directPromotion.user.id } })).role).toBe('member');
  });

  it('creates an approved profile when an already-approved partner invitation is accepted', async () => {
    const [requestingAdmin, firstAdmin, secondAdmin, partner] = await Promise.all([
      makeUser({ role: 'admin' }),
      makeUser({ role: 'admin' }),
      makeUser({ role: 'admin' }),
      makeUser(),
    ]);
    const invitation = await prisma.invitation.create({
      data: {
        token_hash: 'approved-partner-invitation',
        email: partner.user.email,
        role: 'partner',
        source: 'admin',
        expires_at: new Date(Date.now() + 30 * 86_400_000),
        created_by: requestingAdmin.user.id,
      },
    });
    const approval = await prisma.roleApprovalRequest.create({
      data: {
        target_role: 'partner',
        invitation_id: invitation.id,
        requested_by: requestingAdmin.user.id,
        status: 'pending',
      },
    });
    await request(app)
      .put(`/api/v1/admin/access/approvals/${approval.id}/vetting`)
      .set(firstAdmin.auth)
      .send(validVetting());
    await request(app).post(`/api/v1/admin/access/approvals/${approval.id}/approve`).set(firstAdmin.auth);
    const approved = await request(app)
      .post(`/api/v1/admin/access/approvals/${approval.id}/approve`)
      .set(secondAdmin.auth);
    expect(approved.status).toBe(200);
    expect(approved.body.applied_at).toBeNull();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: partner.user.id } })).role).toBe('member');

    const accepted = await prisma.$transaction((tx) =>
      recordAccessAcceptance(tx, invitation, {
        id: partner.user.id,
        role: partner.user.role,
        email_verified: partner.user.email_verified,
        membership_status: partner.user.membership_status,
      })
    );
    expect(accepted.applied).toBe(true);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: partner.user.id } })).role).toBe('partner');
    expect(await prisma.partnerProfile.findUniqueOrThrow({ where: { user_id: partner.user.id } })).toMatchObject({
      approved_by: secondAdmin.user.id,
    });
  });

  it('keeps partner profile administration behind access.manage', async () => {
    const [admin, partner] = await Promise.all([makeUser({ role: 'admin' }), makeUser({ role: 'partner' })]);
    await prisma.partnerProfile.create({
      data: { user_id: partner.user.id, approved_by: admin.user.id, approved_at: new Date() },
    });

    const me = await request(app).get('/api/v1/partner/me').set(partner.auth);
    expect(me.status).toBe(200);
    expect(me.body.profile).toMatchObject({ organization: 'Unspecified', kind: 'other' });
    expect((await request(app).get('/api/v1/admin/partners').set(partner.auth)).status).toBe(403);

    const listed = await request(app).get('/api/v1/admin/partners').set(admin.auth);
    expect(listed.status).toBe(200);
    expect(listed.body.items).toEqual([
      expect.objectContaining({
        user_id: partner.user.id,
        organization: 'Unspecified',
        kind: 'other',
        approved_by: admin.user.id,
        user: { username: partner.user.username, email: partner.user.email },
      }),
    ]);

    const edited = await request(app)
      .patch(`/api/v1/admin/partners/${partner.user.id}`)
      .set(admin.auth)
      .send({ organization: 'Example Foundation', kind: 'grant_maker' });
    expect(edited.status).toBe(200);
    expect(edited.body.profile).toMatchObject({ organization: 'Example Foundation', kind: 'grant_maker' });
  });
});
