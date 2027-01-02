import crypto from 'node:crypto';
import type { Request } from 'express';
import rateLimit, { type Options } from 'express-rate-limit';
import { config } from '../config.js';
import type { AuthRequest } from './auth.js';

// Tests share one address and one process, so limiting would fail unrelated tests.
// The limiter tests switch it on with TEST_RATE_LIMITS=1 and use their own addresses.
const skipInTests = () => config.env === 'test' && process.env.TEST_RATE_LIMITS !== '1';
const limiter = (options: Partial<Options>) => rateLimit({ skip: skipInTests, ...options });

// For routes behind requireAuth: count per member, not per IP, so people sharing a
// school or mobile network don't trip each other's limits.
const byUser = (req: Request) => (req as AuthRequest).userId ?? req.ip ?? 'unknown';

export const globalLimiter = limiter({
  windowMs: 60_000,
  max: 100,
  message: { error: 'Too many requests', code: 'RATE_LIMITED' },
});

export const voteLimiter = limiter({
  windowMs: 60_000,
  max: 5,
  keyGenerator: byUser,
  message: { error: 'Too many vote requests', code: 'RATE_LIMITED' },
});

// Creating or changing content (projects, avatars): generous for a real person,
// tight enough to stop a script filling the database or the image quota.
export const writeLimiter = limiter({
  windowMs: 10 * 60_000,
  max: 30,
  keyGenerator: byUser,
  message: { error: 'Slow down a little and try again shortly', code: 'RATE_LIMITED' },
});

// Credential-guessing surfaces (login, register) — generous enough for a
// real person mistyping a password a few times, tight enough to make
// brute-forcing impractical.
export const authLimiter = limiter({
  windowMs: 15 * 60_000,
  max: 10,
  message: { error: 'Too many attempts — try again later', code: 'RATE_LIMITED' },
});

// Applicants carry an emailed link instead of an account, and a real applicant makes dozens of calls: loading the
// portal, one per Alfred question, hints, uploads. Sharing the 10-per-15-minutes login limit locked people out
// mid-application. Two limits instead:
//  - failures only, per network: guessing links is what needs stopping, and a valid session is not counted;
//  - actions, per link: a generous ceiling so one link cannot be used to hammer the AI quota or storage.
export const applicantFailureLimiter = limiter({
  windowMs: 15 * 60_000,
  max: 30,
  skipSuccessfulRequests: true,
  message: { error: 'Too many attempts — try again later', code: 'RATE_LIMITED' },
});

const byLink = (req: Request) => {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7) : '';
  return token ? `link:${crypto.createHash('sha256').update(token).digest('hex')}` : `ip:${req.ip ?? 'unknown'}`;
};

export const applicantActionLimiter = limiter({
  windowMs: 15 * 60_000,
  max: 200,
  keyGenerator: byLink,
  message: { error: 'You are going very fast. Take a breath and try again in a few minutes.', code: 'RATE_LIMITED' },
});

// Verifying a 6-digit code (1M possibilities) — the account itself already
// locks after MAX_VERIFICATION_ATTEMPTS, this is the per-IP backstop.
export const otpVerifyLimiter = limiter({
  windowMs: 10 * 60_000,
  max: 15,
  message: { error: 'Too many attempts — request a new code', code: 'RATE_LIMITED' },
});

// Requesting a code/link be sent (resend, forgot-password) — the account
// itself already has a 30s cooldown, this stops someone spraying codes at
// many different addresses to abuse Resend as a spam relay.
export const otpRequestLimiter = limiter({
  windowMs: 10 * 60_000,
  max: 5,
  message: { error: 'Too many requests — try again later', code: 'RATE_LIMITED' },
});

// Contact form — every accepted message sends two emails via Resend, so cap
// it per IP to keep it from being used as a spam relay.
export const contactLimiter = limiter({
  windowMs: 10 * 60_000,
  max: 5,
  message: { error: 'Too many messages — try again in a few minutes', code: 'RATE_LIMITED' },
});

// Chat is quick back-and-forth, so it gets its own, tighter-per-minute allowance.
export const messageLimiter = limiter({
  windowMs: 60_000,
  max: 20,
  keyGenerator: byUser,
  message: { error: "You're sending messages very fast. Take a breath and try again in a moment.", code: 'RATE_LIMITED' },
});

// The AI brain costs real quota, so it is limited per member per minute on top of the daily cap.
export const petLimiter = limiter({
  windowMs: 60_000,
  max: 10,
  keyGenerator: byUser,
  message: { error: 'Give Alfred a moment to think. Try again in a little while.', code: 'RATE_LIMITED' },
});

// Typing into a search box fires many requests, so it gets its own, roomier allowance.
export const searchLimiter = limiter({
  windowMs: 60_000,
  max: 60,
  keyGenerator: byUser,
  message: { error: 'Slow down a little and try again shortly', code: 'RATE_LIMITED' },
});

// Event registration needs no account and sends email. A whole class may share one school network, so this is
// roomier than the contact form.
export const eventRegisterLimiter = limiter({
  windowMs: 10 * 60_000,
  max: 40,
  message: { error: 'Too many registrations from this network. Try again in a few minutes.', code: 'RATE_LIMITED' },
});

// Ticket and signing links: only failures count, because guessing is what needs stopping.
export const eventLinkLimiter = limiter({
  windowMs: 15 * 60_000,
  max: 30,
  skipSuccessfulRequests: true,
  message: { error: 'Too many attempts. Try again later.', code: 'RATE_LIMITED' },
});

// The queue at the door moves quickly.
export const eventCheckInLimiter = limiter({
  windowMs: 60_000,
  max: 90,
  keyGenerator: byUser,
  message: { error: 'Slow down a little and try again shortly', code: 'RATE_LIMITED' },
});

// A hall full of people opening their tickets, plus the phones at the door, can all arrive from one address.
export const eventPlatformLimiter = limiter({
  windowMs: 60_000,
  max: 1000,
  message: { error: 'Too many requests', code: 'RATE_LIMITED' },
});

// Live quizzes (/games). A whole hall plays from one Wi-Fi address and every phone checks in every few seconds.
export const gameLimiter = limiter({
  windowMs: 60_000,
  max: 8000,
  message: { error: 'Too many requests', code: 'RATE_LIMITED' },
});

export const gameJoinLimiter = limiter({
  windowMs: 10 * 60_000,
  max: 400,
  message: { error: 'Too many people joining from this network. Try again in a minute.', code: 'RATE_LIMITED' },
});

// Counted per device, so one phone cannot use up the room's allowance. Before joining, a phone has no cookie
// and the whole hall shares one address, so that count is much higher.
export const gameAnswerLimiter = limiter({
  windowMs: 60_000,
  max: (req) => (req.headers.cookie ? 90 : 3000),
  keyGenerator: (req) => (req.headers.cookie ? `game:${crypto.createHash('sha256').update(req.headers.cookie).digest('hex')}` : (req.ip ?? 'unknown')),
  message: { error: 'Slow down a little and try again shortly', code: 'RATE_LIMITED' },
});

// Only wrong PINs count. The host shares the hall's network with the players, so this leaves room for their guesses.
export const gamePinLimiter = limiter({
  windowMs: 15 * 60_000,
  max: 30,
  skipSuccessfulRequests: true,
  message: { error: 'Too many wrong PINs. Wait 15 minutes, or try from another network.', code: 'RATE_LIMITED' },
});
