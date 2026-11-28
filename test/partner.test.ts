import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { prisma } from '../src/db.js';
import { invalidateSettingCache } from '../src/lib/settings.js';
import { makeProject, makeUser } from './factories.js';
import { resetDb } from './helpers.js';

const endpoint = '/api/v1/partner/impact';
const showcaseEndpoint = '/api/v1/partner/showcase';

beforeEach(async () => {
  await resetDb();
  invalidateSettingCache('partner_min_cohort_size');
});
afterAll(() => prisma.$disconnect());

const makeApprovedPartner = async () => {
  const [partner, approver] = await Promise.all([makeUser({ role: 'partner' }), makeUser({ role: 'admin' })]);
  await prisma.partnerProfile.create({
    data: { user_id: partner.user.id, approved_by: approver.user.id, approved_at: new Date() },
  });
  return partner;
};

const assertNoPrivateFields = (value: unknown) => {
  const forbidden = new Set(['id', 'email', 'username', 'full_name', 'birth_date', 'age', 'city', 'location', 'description']);
  const visit = (item: unknown): void => {
    if (Array.isArray(item)) {
      item.forEach(visit);
      return;
    }
    if (item && typeof item === 'object') {
      for (const [key, nested] of Object.entries(item)) {
        expect(forbidden.has(key)).toBe(false);
        visit(nested);
      }
    }
  };
  visit(value);
};

describe('partner impact', () => {
  it('allows partners and admins, denies unrelated roles, and audits each allowed view', async () => {
    const partner = await makeApprovedPartner();
    const admin = await makeUser({ role: 'admin' });
    const member = await makeUser();
    const tutor = await makeUser({ role: 'tutor' });
    const moderator = await makeUser({ role: 'moderator' });

    const partnerResponse = await request(app).get(endpoint).set(partner.auth);
    expect(partnerResponse.status).toBe(200);
    assertNoPrivateFields(partnerResponse.body);
    const adminResponse = await request(app).get(endpoint).set(admin.auth);
    expect(adminResponse.status).toBe(200);
    assertNoPrivateFields(adminResponse.body);
    for (const user of [member, tutor, moderator]) {
      const response = await request(app).get(endpoint).set(user.auth);
      expect(response.status).toBe(403);
      assertNoPrivateFields(response.body);
    }
    expect(await prisma.auditLog.count({ where: { action: 'partner.view' } })).toBe(5);
  });

  it('fails closed when a partner profile is missing or unapproved', async () => {
    const noProfile = await makeUser({ role: 'partner' });
    const unapproved = await makeUser({ role: 'partner' });
    await prisma.partnerProfile.create({ data: { user_id: unapproved.user.id } });

    for (const user of [noProfile, unapproved]) {
      const response = await request(app).get(endpoint).set(user.auth);
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('PARTNER_PROFILE_REQUIRED');
    }
  });

  it('suppresses country cohorts below the threshold and aggregates monthly impact', async () => {
    const partner = await makeApprovedPartner();
    await prisma.systemSetting.create({
      data: { key: 'partner_min_cohort_size', value: 10, updated_by: partner.user.id },
    });
    const now = new Date();
    const window = await prisma.applicationWindow.create({
      data: {
        opens_at: new Date(now.getTime() - 30 * 86_400_000),
        closes_at: new Date(now.getTime() - 15 * 86_400_000),
        decisions_publish_at: new Date(now.getTime() - 14 * 86_400_000),
        form_version: 'test',
        status: 'closed',
      },
    });
    let memberIndex = 0;
    const addCountryMembers = async (country: string, count: number) => {
      for (let i = 0; i < count; i += 1) {
        memberIndex += 1;
        const user = await prisma.user.create({
          data: {
            username: `impact-member-${memberIndex}`,
            full_name: 'Test Member',
            email: `impact-member-${memberIndex}@test.local`,
            role: 'member',
          },
        });
        const application = await prisma.application.create({
          data: {
            reference: `TX-IMPACT-${memberIndex}`,
            window_id: window.id,
            status: 'accepted',
            email: user.email,
            full_name: user.full_name,
            birth_date: new Date('2005-01-01T00:00:00.000Z'),
            country,
            city: 'Private city',
            whatsapp: '+12345678901',
            education_level: 'secondary',
          },
        });
        await prisma.invitation.create({
          data: {
            token_hash: `impact-token-${memberIndex}`,
            email: user.email,
            role: 'member',
            source: 'application',
            application_id: application.id,
            expires_at: new Date(Date.now() + 365 * 86_400_000),
            used_by: user.id,
          },
        });
      }
    };
    await addCountryMembers('Nigeria', 9);
    await addCountryMembers('Ghana', 10);
    await addCountryMembers('Kenya', 11);

    const priorMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 10, 12));
    const impactUser = await prisma.user.create({
      data: {
        username: 'impact-owner',
        full_name: 'Test Member',
        email: 'impact-owner@test.local',
        role: 'member',
        created_at: priorMonth,
      },
    });
    await prisma.project.create({
      data: {
        user_id: impactUser.id,
        name: 'Impact project',
        slug: 'impact-project',
        short_description: 'Test project',
        description: 'Private project text',
        category: 'education',
        tags: [],
        created_at: priorMonth,
      },
    });
    const track = await prisma.track.create({
      data: { slug: 'impact-track', title: 'Impact track', description: 'Test track' },
    });
    const lesson = await prisma.lesson.create({
      data: {
        track_id: track.id,
        slug: 'impact-lesson',
        title: 'Impact lesson',
        summary: 'Test lesson',
        body: 'Private lesson text',
      },
    });
    await prisma.lessonProgress.create({
      data: { user_id: impactUser.id, lesson_id: lesson.id, completed_at: priorMonth },
    });
    await prisma.event.create({
      data: { title: 'Impact event', description: 'Private event text', starts_at: priorMonth },
    });
    const tutor = await makeUser({ role: 'tutor' });
    const classRecord = await prisma.class.create({
      data: {
        tutor_id: tutor.user.id,
        title: 'Impact class',
        description: 'Private class text',
        slug: 'impact-class',
        status: 'open',
      },
    });
    await prisma.classSession.create({
      data: {
        class_id: classRecord.id,
        starts_at: priorMonth,
        ends_at: new Date(priorMonth.getTime() + 60 * 60 * 1000),
      },
    });

    const response = await request(app).get(endpoint).set(partner.auth);
    expect(response.status).toBe(200);
    assertNoPrivateFields(response.body);
    const countryCounts = new Map(
      response.body.countries.map((row: { country: string; member_count: number | null; suppressed: boolean }) => [
        row.country,
        row,
      ])
    );
    expect(countryCounts.get('Nigeria')).toMatchObject({ member_count: null, suppressed: true });
    expect(countryCounts.get('Ghana')).toMatchObject({ member_count: 10, suppressed: false });
    expect(countryCounts.get('Kenya')).toMatchObject({ member_count: 11, suppressed: false });
    const month = priorMonth.toISOString().slice(0, 7);
    const monthly = response.body.monthly.find((row: { month: string }) => row.month === month);
    expect(monthly).toMatchObject({
      members_joined: 1,
      labs_created: 1,
      lessons_completed: 1,
      events_held: 1,
      classes_run: 1,
    });
    expect(response.body.totals).toMatchObject({
      labs_created: 1,
      lessons_completed: 1,
      events_held: 1,
      classes_run: 1,
    });
    expect(await prisma.auditLog.count({ where: { action: 'partner.view', actor_id: partner.user.id } })).toBe(1);
  });
});

describe('partner showcase', () => {
  it('returns only opted-in visible projects through a privacy-safe projection', async () => {
    const partner = await makeApprovedPartner();
    const publicOwner = await makeUser();
    const privateOwner = await makeUser();
    const ownerWithoutSettings = await makeUser();
    const inactiveOwner = await makeUser();
    await prisma.userSettings.update({ where: { user_id: privateOwner.user.id }, data: { public_profile: false } });
    await prisma.userSettings.delete({ where: { user_id: ownerWithoutSettings.user.id } });
    await prisma.user.update({ where: { id: inactiveOwner.user.id }, data: { membership_status: 'inactive' } });
    const publicProject = await makeProject(publicOwner.user.id, {
      name: 'Public build',
      showcase_opt_in: true,
      showcase_opted_in_at: new Date('2026-11-01T00:00:00.000Z'),
    });
    const privateProject = await makeProject(privateOwner.user.id, {
      name: 'Private profile build',
      showcase_opt_in: true,
      showcase_opted_in_at: new Date('2026-11-02T00:00:00.000Z'),
    });
    const noSettingsProject = await makeProject(ownerWithoutSettings.user.id, {
      name: 'Missing settings build',
      showcase_opt_in: true,
      showcase_opted_in_at: new Date('2026-11-03T00:00:00.000Z'),
    });
    const inactiveProject = await makeProject(inactiveOwner.user.id, { showcase_opt_in: true });
    const optedOut = await makeProject(publicOwner.user.id);
    const hidden = await makeProject(publicOwner.user.id, { showcase_opt_in: true, hidden: true });

    const response = await request(app).get(showcaseEndpoint).set(partner.auth);
    expect(response.status).toBe(200);
    expect(response.body.projects.map((project: { slug: string }) => project.slug)).toEqual([noSettingsProject.slug, privateProject.slug, publicProject.slug]);
    const displayNames = new Map(response.body.projects.map((project: { slug: string; display_name: string }) => [project.slug, project.display_name]));
    expect(displayNames.get(noSettingsProject.slug)).toBe('a TeenovateX builder');
    expect(displayNames.get(privateProject.slug)).toBe('a TeenovateX builder');
    expect(displayNames.get(publicProject.slug)).toBe(publicOwner.user.username);
    assertNoPrivateFields(response.body);

    const detail = await request(app).get(`${showcaseEndpoint}/${publicProject.slug}`).set(partner.auth);
    expect(detail.status).toBe(200);
    expect(detail.body.project).toMatchObject({ slug: publicProject.slug, display_name: publicOwner.user.username });
    assertNoPrivateFields(detail.body);
    expect((await request(app).get(`${showcaseEndpoint}/${optedOut.slug}`).set(partner.auth)).status).toBe(404);
    expect((await request(app).get(`${showcaseEndpoint}/${hidden.slug}`).set(partner.auth)).status).toBe(404);
    expect((await request(app).get(`${showcaseEndpoint}/${inactiveProject.slug}`).set(partner.auth)).status).toBe(404);
    expect((await request(app).get(showcaseEndpoint).set(publicOwner.auth)).status).toBe(403);
    expect(await prisma.auditLog.count({ where: { action: 'partner.view' } })).toBe(6);
  });

  it('lets only the owner opt in and makes opt-out immediately effective', async () => {
    const owner = await makeUser();
    const otherMember = await makeUser();
    const partner = await makeApprovedPartner();
    const project = await makeProject(owner.user.id);

    expect((await request(app).patch(`/api/v1/projects/${project.id}`).set(otherMember.auth).send({ showcase_opt_in: true })).status).toBe(403);
    const optedIn = await request(app).patch(`/api/v1/projects/${project.id}`).set(owner.auth).send({ showcase_opt_in: true });
    expect(optedIn.status).toBe(200);
    expect(optedIn.body).toMatchObject({ showcase_opt_in: true, showcase_opted_in_by: owner.user.id });
    expect(optedIn.body.showcase_opted_in_at).not.toBeNull();
    expect((await request(app).get(showcaseEndpoint).set(partner.auth)).body.projects.map((row: { slug: string }) => row.slug)).toContain(project.slug);

    const optedOut = await request(app).patch(`/api/v1/projects/${project.id}`).set(owner.auth).send({ showcase_opt_in: false });
    expect(optedOut.status).toBe(200);
    expect(optedOut.body).toMatchObject({ showcase_opt_in: false, showcase_opted_in_at: null, showcase_opted_in_by: null });
    expect((await request(app).get(showcaseEndpoint).set(partner.auth)).body.projects).toEqual([]);
    expect((await request(app).get(`${showcaseEndpoint}/${project.slug}`).set(partner.auth)).status).toBe(404);
    expect(await prisma.auditLog.count({ where: { action: { in: ['project.showcase.opt_in', 'project.showcase.opt_out'] } } })).toBe(2);
    expect((await request(app).patch(`/api/v1/projects/${project.id}`).set(owner.auth).send({ showcase_opt_in: 'yes' })).status).toBe(400);
  });

  it('requires an eligible member and guardian confirmation below the configured age threshold', async () => {
    const minor = await makeUser({ birth_date: new Date('2013-01-01T00:00:00.000Z') });
    const project = await makeProject(minor.user.id);
    const path = `/api/v1/projects/${project.id}`;
    const missingConsent = await request(app).patch(path).set(minor.auth).send({ showcase_opt_in: true });
    expect(missingConsent.status).toBe(403);
    expect(missingConsent.body.code).toBe('GUARDIAN_CONSENT_REQUIRED');

    const now = new Date();
    const window = await prisma.applicationWindow.create({
      data: {
        opens_at: new Date(now.getTime() - 30 * 86_400_000),
        closes_at: new Date(now.getTime() - 15 * 86_400_000),
        decisions_publish_at: new Date(now.getTime() - 14 * 86_400_000),
        form_version: 'test',
        status: 'closed',
      },
    });
    const application = await prisma.application.create({
      data: {
        reference: 'TX-SHOWCASE-001',
        window_id: window.id,
        status: 'accepted',
        email: minor.user.email,
        full_name: minor.user.full_name,
        birth_date: minor.user.birth_date!,
        country: 'Ghana',
        city: 'Private city',
        whatsapp: '+12345678901',
        education_level: 'secondary',
      },
    });
    await prisma.guardianConsent.create({
      data: {
        application_id: application.id,
        parent_email: 'guardian@test.local',
        token_hash: 'showcase-guardian-token',
        text_version: 'v1',
        status: 'confirmed',
        expires_at: new Date(Date.now() + 30 * 86_400_000),
        confirmed_at: new Date(),
      },
    });
    await prisma.invitation.create({
      data: {
        token_hash: 'showcase-invitation-token',
        email: minor.user.email,
        role: 'member',
        source: 'application',
        application_id: application.id,
        expires_at: new Date(Date.now() + 30 * 86_400_000),
        used_at: new Date(),
        used_by: minor.user.id,
      },
    });
    expect((await request(app).patch(path).set(minor.auth).send({ showcase_opt_in: true })).status).toBe(200);

    const moderator = await makeUser({ role: 'moderator' });
    const moderatorProject = await makeProject(moderator.user.id);
    expect((await request(app).patch(`/api/v1/projects/${moderatorProject.id}`).set(moderator.auth).send({ showcase_opt_in: true })).status).toBe(403);
  });
});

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

    const updated = await request(app)
      .patch(`/api/v1/admin/partner-inquiries/${row.id}`)
      .set(admin.auth)
      .send({ status: 'contacted' });
    expect(updated.status).toBe(200);
    expect(updated.body.inquiry).toMatchObject({ status: 'contacted', handled_by: admin.user.id });
  });
});
