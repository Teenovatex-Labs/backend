import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { prisma } from '../src/db.js';
import { recordAccessAcceptance } from '../src/lib/invitations.js';
import { makeUser } from './factories.js';
import { resetDb } from './helpers.js';

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

describe('partner profiles and approval', () => {
  it('creates a pending profile on invitation acceptance and requires a different admin to approve it', async () => {
    const inviter = await makeUser({ role: 'admin' });
    const approver = await makeUser({ role: 'admin' });
    const partner = await makeUser({ role: 'partner' });
    const noProfile = await makeUser({ role: 'partner' });
    const invitation = await prisma.invitation.create({
      data: {
        token_hash: 'partner-profile-invitation',
        email: partner.user.email,
        role: 'partner',
        source: 'admin',
        expires_at: new Date(Date.now() + 30 * 86_400_000),
        used_at: new Date(),
        used_by: partner.user.id,
        created_by: inviter.user.id,
      },
    });
    await prisma.$transaction((tx) => recordAccessAcceptance(tx, invitation, partner.user.id));

    expect((await request(app).get('/api/v1/partner/me').set(noProfile.auth)).status).toBe(403);
    expect((await request(app).get('/api/v1/partner/me').set(partner.auth)).body.code).toBe('PARTNER_PROFILE_REQUIRED');
    expect((await request(app).post(`/api/v1/admin/partners/${partner.user.id}/approve`).set(inviter.auth)).body.code).toBe('SECOND_APPROVER_REQUIRED');

    const approved = await request(app).post(`/api/v1/admin/partners/${partner.user.id}/approve`).set(approver.auth);
    expect(approved.status).toBe(200);
    expect(approved.body.approved_by).toBe(approver.user.id);

    const me = await request(app).get('/api/v1/partner/me').set(partner.auth);
    expect(me.status).toBe(200);
    expect(me.body.profile).toMatchObject({ organization: 'Unspecified', kind: 'other' });

    const listed = await request(app).get('/api/v1/admin/partners').set(approver.auth);
    expect(listed.status).toBe(200);
    expect(listed.body.items).toEqual([
      expect.objectContaining({
        user_id: partner.user.id,
        organization: 'Unspecified',
        kind: 'other',
        approved_by: approver.user.id,
        user: { username: partner.user.username, email: partner.user.email },
      }),
    ]);

    const edited = await request(app)
      .patch(`/api/v1/admin/partners/${partner.user.id}`)
      .set(approver.auth)
      .send({ organization: 'Example Foundation', kind: 'grant_maker' });
    expect(edited.status).toBe(200);
    expect(edited.body.profile).toMatchObject({ organization: 'Example Foundation', kind: 'grant_maker' });

    const views = await request(app).get('/api/v1/admin/partner-views?limit=10').set(approver.auth);
    expect(views.status).toBe(200);
    expect(views.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actor_id: partner.user.id,
          actor: { id: partner.user.id, username: partner.user.username, email: partner.user.email },
          endpoint: '/partner/me',
        }),
      ])
    );
    expect((await request(app).get('/api/v1/admin/partners').set(noProfile.auth)).status).toBe(403);
  });
});
