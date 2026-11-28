import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/resend.js', () => ({ sendContactMessage: vi.fn() }));

import { sendContactMessage } from '../src/lib/resend.js';
import { app } from '../src/app.js';
import { prisma } from '../src/db.js';
import { resetDb } from './helpers.js';

beforeEach(async () => {
  await resetDb();
  vi.mocked(sendContactMessage).mockReset();
  vi.mocked(sendContactMessage).mockResolvedValue(undefined);
});
afterAll(() => prisma.$disconnect());

describe('contact inquiries', () => {
  it('records partner-related topics and still emails the contact inbox', async () => {
    const response = await request(app).post('/api/v1/contact').send({
      name: 'Sam Example',
      email: 'sam@example.test',
      topic: 'sponsor',
      message: 'We would like to discuss sponsorship.',
    });

    expect(response.status).toBe(200);
    expect(sendContactMessage).toHaveBeenCalledWith({
      name: 'Sam Example',
      email: 'sam@example.test',
      topic: 'sponsor',
      message: 'We would like to discuss sponsorship.',
    });
    expect(await prisma.partnerInquiry.findFirstOrThrow()).toMatchObject({
      name: 'Sam Example',
      email: 'sam@example.test',
      partner_id: null,
      source_topic: 'sponsor',
      kind: 'sponsorship',
      message: 'We would like to discuss sponsorship.',
      status: 'new',
    });
  });

  it('does not create inquiries for unrelated topics or honeypot submissions', async () => {
    await request(app).post('/api/v1/contact').send({
      name: 'Sam Example',
      email: 'sam@example.test',
      topic: 'hello',
      message: 'Just wanted to say hello.',
    });
    await request(app).post('/api/v1/contact').send({
      name: 'Bot Example',
      email: 'bot@example.test',
      topic: 'donate',
      message: 'This is a filled honeypot submission.',
      website: 'https://bot.invalid',
    });

    expect(await prisma.partnerInquiry.count()).toBe(0);
    expect(sendContactMessage).toHaveBeenCalledTimes(1);
  });

  it('keeps the inquiry when contact email delivery fails', async () => {
    vi.mocked(sendContactMessage).mockRejectedValueOnce(new Error('mail unavailable'));

    const response = await request(app).post('/api/v1/contact').send({
      name: 'Sam Example',
      email: 'sam@example.test',
      topic: 'donate',
      message: 'We would like to make a donation.',
    });

    expect(response.status).toBe(502);
    expect(await prisma.partnerInquiry.findFirstOrThrow()).toMatchObject({
      email: 'sam@example.test',
      source_topic: 'donate',
      kind: 'other',
      message: 'We would like to make a donation.',
    });
  });
});
