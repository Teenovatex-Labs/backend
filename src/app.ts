import './config.js';
import partnerRouter from './routes/partner.js';
import partnerManagementRouter from './routes/partnerManagement.js';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { config } from './config.js';
import { prisma } from './db.js';
import { eventPlatformLimiter, gameLimiter, globalLimiter } from './middleware/rateLimiter.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import authRouter from './routes/auth.js';
import accessRouter from './routes/access.js';
import usersRouter from './routes/users.js';
import projectsRouter from './routes/projects.js';
import votesRouter from './routes/votes.js';
import eventsRouter from './routes/events.js';
import hostedEventsRouter from './routes/hostedEvents.js';
import gamesRouter from './routes/games.js';
import { startEventMail } from './jobs/eventMail.js';
import learnRouter from './routes/learn.js';
import { blocksRouter, reportsRouter } from './routes/safety.js';
import adminRouter from './routes/admin.js';
import communityRouter from './routes/community.js';
import messagesRouter from './routes/messages.js';
import labsDeepRouter from './routes/labsDeep.js';
import petRouter from './routes/pet.js';
import announcementsRouter from './routes/announcements.js';
import rewardsRouter from './routes/rewards.js';
import searchRouter from './routes/search.js';
import realtimeRouter from './routes/realtime.js';
import { startReminders } from './jobs/reminders.js';
import { startApplicationReminders } from './jobs/applicationReminders.js';
import { startDecisionEmails } from './jobs/decisionEmails.js';
import { startRetention } from './jobs/retention.js';
import pointsRouter from './routes/points.js';
import leaderboardRouter from './routes/leaderboard.js';
import notificationsRouter from './routes/notifications.js';
import settingsAdminRouter from './routes/settings-admin.js';
import settingsRouter from './routes/settings.js';
import pushRouter from './routes/push.js';
import contactRouter from './routes/contact.js';
import tutorRouter from './routes/tutor.js';
import classesRouter from './routes/classes.js';
import assignmentsRouter from './routes/assignments.js';
import admissionsRouter from './routes/admissions.js';
import { adminOnboardingRouter, onboardingRouter } from './routes/onboarding.js';
import { adminBadgeAwardsRouter, adminBadgesRouter, badgesRouter } from './routes/badges.js';
import seasonsRouter, { publicSeasonsRouter } from './routes/seasons.js';
import pointRulesRouter from './routes/pointRules.js';
import { adminChallengesRouter, challengesRouter } from './routes/challenges.js';
import { adminPairingRouter, pairingRouter } from './routes/pairing.js';
import { adminMembershipRouter, membershipRouter } from './routes/membership.js';
import adminCohortsRouter from './routes/adminCohorts.js';
import adminHistoryRouter from './routes/adminHistory.js';
import adminApplicationsRouter from './routes/adminApplications.js';
import moderationRouter from './routes/moderation.js';

const app = express();

app.disable('x-powered-by');

// Behind nginx every request arrives from 127.0.0.1; trusting one proxy hop makes
// req.ip (and so every rate limiter) key on the real visitor instead.
app.set('trust proxy', 1);

app.use(helmet());

// Only the origins listed in FRONTEND_URL may call the API from a browser. There is
// deliberately no wildcard fallback: a missing list fails at startup in production.
const eventsOrigin = new URL(config.eventsUrl).origin;
app.use(
  cors({
    origin: (origin, done) => done(null, !!origin && (config.allowedOrigins.includes(origin) || origin === eventsOrigin)),
    credentials: true,
  })
);

// The largest legitimate JSON body is a project description; images go through multer.
app.use(express.json({ limit: '100kb' }));
// Everyone at an event shares the venue's network, so the event platform has its own, roomier limit.
const eventApi = '/api/v1/hosted-events';
app.use(eventApi, eventPlatformLimiter);
const gameApi = '/api/v1/games';
app.use(gameApi, gameLimiter);
app.use((req, res, next) => (req.path.startsWith(`${eventApi}/`) || req.path === eventApi || req.path.startsWith(`${gameApi}/`) ? next() : globalLimiter(req, res, next)));

const v1 = '/api/v1';
app.use(`${v1}`, partnerManagementRouter);
app.use(`${v1}/auth`, authRouter);
app.use(`${v1}/partner`, partnerRouter);
app.use(`${v1}/users`, usersRouter);
app.use(`${v1}/projects`, projectsRouter);
app.use(`${v1}/projects`, labsDeepRouter);
app.use(`${v1}/votes`, votesRouter);
app.use(`${v1}/events`, eventsRouter);
app.use(`${v1}/hosted-events`, hostedEventsRouter);
app.use(gameApi, gamesRouter);
app.use(`${v1}/learn`, learnRouter);
app.use(`${v1}/reports`, reportsRouter);
app.use(`${v1}/blocks`, blocksRouter);
app.use(`${v1}/admin/cohorts`, adminCohortsRouter);
app.use(`${v1}/admin/access`, accessRouter);
app.use(`${v1}/admin/admissions-history`, adminHistoryRouter);
app.use(`${v1}/admin/seasons`, seasonsRouter);
app.use(`${v1}/seasons`, publicSeasonsRouter);
app.use(`${v1}/admin/point-rules`, pointRulesRouter);
app.use(`${v1}/admin/challenges`, adminChallengesRouter);
app.use(`${v1}/challenges`, challengesRouter);
app.use(`${v1}/admin`, adminPairingRouter);
app.use(`${v1}/pairings`, pairingRouter);
app.use(`${v1}/admin`, adminMembershipRouter);
app.use(`${v1}/membership`, membershipRouter);
app.use(`${v1}/admin/badges`, adminBadgesRouter);
app.use(`${v1}/admin/badge-awards`, adminBadgeAwardsRouter);
app.use(`${v1}/badges`, badgesRouter);
app.use(`${v1}/admin/onboarding`, adminOnboardingRouter);
app.use(`${v1}/onboarding`, onboardingRouter);
app.use(`${v1}/admin/applications`, adminApplicationsRouter);
app.use(`${v1}/admin/moderation`, moderationRouter);
app.use(`${v1}/admin`, adminRouter);
app.use(`${v1}/applications`, admissionsRouter);
app.use(`${v1}/community`, communityRouter);
app.use(`${v1}/messages`, messagesRouter);
app.use(`${v1}/pet`, petRouter);
app.use(`${v1}/announcements`, announcementsRouter);
app.use(`${v1}/rewards`, rewardsRouter);
app.use(`${v1}/search`, searchRouter);
app.use(`${v1}/realtime`, realtimeRouter);
app.use(`${v1}/points`, pointsRouter);
app.use(`${v1}/leaderboard`, leaderboardRouter);
app.use(`${v1}/notifications`, notificationsRouter);
app.use(`${v1}/settings`, settingsRouter);
app.use(`${v1}/admin/settings`, settingsAdminRouter);
app.use(`${v1}/push`, pushRouter);
app.use(`${v1}/contact`, contactRouter);
app.use(`${v1}/tutor`, tutorRouter);
app.use(v1, classesRouter);
app.use(v1, assignmentsRouter);

app.get('/', (_req, res) => res.json({ status: 'TX API v1 running' }));

// Liveness answers instantly (is the process up?); readiness also proves the database
// is reachable. Point uptime monitoring at /health/ready.
app.get('/health', (_req, res) => res.json({ status: 'ok' }));
app.get('/health/ready', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ready' });
  } catch {
    res.status(503).json({ status: 'unavailable', code: 'DB_UNAVAILABLE' });
  }
});

app.use(notFound);
app.use(errorHandler);

if (config.env !== 'test') {
  app.listen(config.port, () => console.log(`Server running on port http://localhost:${config.port}`));
  startReminders();
  startRetention();
  startEventMail();
  startApplicationReminders();
  startDecisionEmails();
}

export { app };
