import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { prisma } from '../src/db.js';
import { makeUser } from './factories.js';
import { resetDb } from './helpers.js';

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

describe('partner inquiries', () => {
  it('lets approved partners submit inquiries and admins triage them', async () => {
    const admin = await makeUser({ role: 'admin' });
    const partner = await makeUser({ role: 'partner' });
    const member = await makeUser();
    await prisma.partnerProfile.create({
      data: { user_id: partner.user.id, approved_by: admin.user.id, approved_at: new Date() },
    });

    const created = await request(app)
      .post('/api/v1/partner/inquiries')
      .set(partner.auth)
      .send({ kind: 'grant', message: 'We would like to support a learning cohort.', intended_amount_usd: 5000 });
    expect(created.status).toBe(201);
    const row = await prisma.partnerInquiry.findUniqueOrThrow({ where: { id: created.body.inquiry.id } });
    expect(row).toMatchObject({
      partner_id: partner.user.id,
      email: null,
      kind: 'grant',
      message: 'We would like to support a learning cohort.',
      intended_amount_usd: '5000',
      status: 'new',
    });

    expect((await request(app).post('/api/v1/partner/inquiries').set(member.auth).send({
      kind: 'grant',
      message: 'We would like to support a learning cohort.',
    })).status).toBe(403);
    expect((await request(app).post('/api/v1/partner/inquiries').set(partner.auth).send({
      kind: 'grant',
      message: 'We would like to support a learning cohort.',
      card_number: '4242424242424242',
    })).status).toBe(400);

    const listed = await request(app).get('/api/v1/admin/partner-inquiries').set(admin.auth);
    expect(listed.status).toBe(200);
    expect(listed.body.items).toEqual([
      expect.objectContaining({
        id: row.id,
        partner_id: partner.user.id,
        partner: { id: partner.user.id, username: partner.user.username, email: partner.user.email },
        status: 'new',
      }),
    ]);
    expect((await request(app).get('/api/v1/admin/partner-inquiries').set(member.auth)).status).toBe(403);
    expect((await request(app).get('/api/v1/admin/partner-inquiries').set(partner.auth)).status).toBe(403);

    const updated = await request(app)
      .patch(`/api/v1/admin/partner-inquiries/${row.id}`)
      .set(admin.auth)
      .send({ status: 'contacted' });
    expect(updated.status).toBe(200);
    expect(updated.body.inquiry).toMatchObject({ status: 'contacted', handled_by: admin.user.id });
  });
});
