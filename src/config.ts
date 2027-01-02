import dotenv from 'dotenv';
import { z } from 'zod';

// Loading .env here (and importing this module first everywhere that reads
// config) guarantees values exist before anything reads them. Under systemd the
// same variables arrive through EnvironmentFile and dotenv leaves them alone.
// Tests never read .env: it holds real keys (email, uploads) that a test must not touch.
if (process.env.NODE_ENV !== 'test') dotenv.config();

// Outside production a missing secret gets a clearly-named development value so
// local work and tests run without setup. In production nothing is ever defaulted:
// the process refuses to start instead of signing tokens with a guessable key.
const buildSchema = (isProduction: boolean) => {
  const devDefault = (value: string) => (isProduction ? undefined : value);

  return z
    .object({
      NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
      PORT: z.coerce.number().int().positive().default(3000),
      DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
      JWT_SECRET: z
        .string()
        .min(32, 'JWT_SECRET must be at least 32 characters')
        .default(devDefault('dev-only-access-secret-do-not-use-in-production') as string),
      JWT_REFRESH_SECRET: z
        .string()
        .min(32, 'JWT_REFRESH_SECRET must be at least 32 characters')
        .default(devDefault('dev-only-refresh-secret-do-not-use-in-production') as string),
      // Comma-separated list of browser origins allowed by CORS.
      FRONTEND_URL: z
        .string()
        .min(1, 'FRONTEND_URL is required')
        .default(devDefault('http://localhost:3000,http://app.localhost:3000') as string),
      SITE_URL: z.string().default('https://www.teenovatex.org'),
      APP_URL: z.string().default('https://app.teenovatex.org'),
      // The event platform. Links in event emails start here, and its origin may always call the API.
      EVENTS_URL: z.string().url().default('https://events.teenovatex.org'),
      // This API's own public address, for the QR picture and calendar file linked from emails.
      API_URL: z.string().url().default('https://api.teenovatex.org'),
      // Organizers run events from the admin console.
      ADMIN_URL: z.string().url().default('https://admin.teenovatex.org'),
      // Event emails go through this Gmail account when both are set, otherwise through Resend.
      GMAIL_USER: z.string().optional(),
      GMAIL_APP_PASSWORD: z.string().optional(),
      // Event emails per rolling 24 hours; the rest wait in the queue. Gmail allows about 500.
      EVENT_EMAIL_DAILY_LIMIT: z.coerce.number().int().positive().default(400),
      // Opens the host controls of live quizzes (/games).
      GAMES_HOST_PIN: z.string().trim().min(4).catch('1234'),
      GOOGLE_CLIENT_ID: z.string().optional(),
      RESEND_API_KEY: z.string().optional(),
      RESEND_FROM: z.string().default('TeenovateX Labs <onboarding@resend.dev>'),
      CONTACT_TO: z.string().optional(),
      CLOUDINARY_CLOUD_NAME: z.string().optional(),
      CLOUDINARY_API_KEY: z.string().optional(),
      CLOUDINARY_API_SECRET: z.string().optional(),
      // S3-compatible storage (Neon storage) for private PDFs. All five must be set to switch it on.
      S3_ENDPOINT: z.string().url().optional(),
      S3_REGION: z.string().optional(),
      S3_BUCKET: z.string().optional(),
      S3_ACCESS_KEY_ID: z.string().optional(),
      S3_SECRET_ACCESS_KEY: z.string().optional(),
      // Alfred's brain: free-tier providers tried in order, each with any number of keys
      // (comma-separated) so a spare key takes over when one is rate-limited.
      SENTRY_DSN: z.string().url().optional(),
      GEMINI_API_KEYS: z.string().optional(),
      // Web push. Without both keys, push is simply off.
      VAPID_PUBLIC_KEY: z.string().optional(),
      VAPID_PRIVATE_KEY: z.string().optional(),
      VAPID_SUBJECT: z.string().default('mailto:hello@teenovatex.org'),
      GEMINI_MODEL: z.string().default('gemini-flash-lite-latest'),
      GROQ_API_KEYS: z.string().optional(),
      GROQ_MODEL: z.string().default('openai/gpt-oss-20b'),
      PET_PROVIDER_ORDER: z.string().default('gemini,groq'),
      PET_DAILY_LIMIT: z.coerce.number().int().positive().default(40),
      // Global kill switch: set to "false" to turn the AI brain off for everyone at once.
      // Separate kill switch for the admissions interview. "false" falls back to the fixed question bank at once.
      // Comma-separated emails of the designated safeguarding lead and deputy (docs/SAFEGUARDING-ROLES.md, section E).
      // Serious safety alerts go only to them. Unset, they fall back to admins and a warning is logged.
      SAFEGUARDING_LEAD_EMAILS: z.string().optional(),
      // Extra addresses a test admissions window may email (comma-separated). Admin and moderator addresses are always allowed, with or without a +tag.
      TEST_EMAIL_ALLOWLIST: z.string().optional(),
      ADMISSIONS_AI_ENABLED: z.string().default('true'),
      // The reviewer's machine-written summary and evidence by criterion. "false" switches both off.
      ADMISSIONS_SUMMARY_ENABLED: z.string().default('true'),
      ADMISSIONS_SUGGESTED_RATINGS: z.enum(['after_review', 'always', 'off']).default('after_review'),
      PET_AI_ENABLED: z.string().default('true'),
      // Comma-separated emails that become admin automatically once they have verified the address.
      ADMIN_EMAILS: z.string().optional(),
      // The one account that outranks every admin and that nobody else can change. Recognised once verified.
      SUPER_ADMIN_EMAIL: z.string().email().default('anasabubakar7000@gmail.com'),
      // "true" closes open sign-up: a new account then needs an invitation. Off by default so
      // deploying the code does not lock anyone out before the first intake has run.
      REQUIRE_INVITATION: z.string().default('true'),
      // Applicants younger than this need a parent or guardian to confirm after acceptance.
      // A setting because the right age depends on the law where the member lives; counsel decides.
      // Where new members are sent during onboarding. Unset means that step shows no link.
      ONBOARDING_WHATSAPP_URL: z.string().url().optional(),
      ONBOARDING_HCB_URL: z.string().url().optional(),
      GUARDIAN_AGE_BELOW: z.coerce.number().int().min(13).max(21).default(16),
    })
    .refine((c) => c.JWT_SECRET !== c.JWT_REFRESH_SECRET, {
      message: 'JWT_SECRET and JWT_REFRESH_SECRET must be different',
      path: ['JWT_REFRESH_SECRET'],
    });
};

const splitKeys = (raw?: string) => (raw ?? '').split(',').map((k) => k.trim()).filter(Boolean);

export const parseConfig = (env: NodeJS.ProcessEnv) => {
  const result = buildSchema(env.NODE_ENV === 'production').safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `  - ${i.path.join('.') || 'config'}: ${i.message}`).join('\n');
    throw new Error(`Invalid server configuration:\n${problems}`);
  }
  const c = result.data;
  return {
    env: c.NODE_ENV,
    isProduction: c.NODE_ENV === 'production',
    port: c.PORT,
    databaseUrl: c.DATABASE_URL,
    jwt: { access: c.JWT_SECRET, refresh: c.JWT_REFRESH_SECRET },
    allowedOrigins: c.FRONTEND_URL.split(',').map((o) => o.trim()).filter(Boolean),
    siteUrl: c.SITE_URL,
    appUrl: c.APP_URL,
    eventsUrl: c.EVENTS_URL.replace(/\/$/, ''),
    apiUrl: c.API_URL.replace(/\/$/, ''),
    adminUrl: c.ADMIN_URL.replace(/\/$/, ''),
    eventMail: { gmailUser: c.GMAIL_USER, gmailPassword: c.GMAIL_APP_PASSWORD?.replace(/\s/g, ''), dailyLimit: c.EVENT_EMAIL_DAILY_LIMIT },
    gamesHostPin: c.GAMES_HOST_PIN,
    googleClientId: c.GOOGLE_CLIENT_ID,
    resend: { apiKey: c.RESEND_API_KEY, from: c.RESEND_FROM },
    contactTo: c.CONTACT_TO,
    adminEmails: splitKeys(c.ADMIN_EMAILS).map((e) => e.toLowerCase()),
    superAdminEmail: c.SUPER_ADMIN_EMAIL.toLowerCase(),
    requireInvitation: c.REQUIRE_INVITATION === 'true',
    guardianAgeBelow: c.GUARDIAN_AGE_BELOW,
    onboarding: { whatsappUrl: c.ONBOARDING_WHATSAPP_URL, hcbUrl: c.ONBOARDING_HCB_URL },
    safeguardingEmails: splitKeys(c.SAFEGUARDING_LEAD_EMAILS).map((e) => e.toLowerCase()),
    testEmailAllowlist: splitKeys(c.TEST_EMAIL_ALLOWLIST).map((e) => e.toLowerCase()),
    admissionsAiEnabled: c.ADMISSIONS_AI_ENABLED !== 'false',
    admissionsSummaryEnabled: c.ADMISSIONS_SUMMARY_ENABLED !== 'false',
    // When a reviewer sees Alfred's suggested 1-5 ratings: only after saving their own, always, or never.
    suggestedRatings: c.ADMISSIONS_SUGGESTED_RATINGS,
    pet: {
      enabled: c.PET_AI_ENABLED !== 'false',
      dailyLimit: c.PET_DAILY_LIMIT,
      order: c.PET_PROVIDER_ORDER.split(',').map((x) => x.trim()).filter((x): x is 'gemini' | 'groq' => x === 'gemini' || x === 'groq'),
      gemini: { keys: splitKeys(c.GEMINI_API_KEYS), model: c.GEMINI_MODEL },
      groq: { keys: splitKeys(c.GROQ_API_KEYS), model: c.GROQ_MODEL },
    },
    sentryDsn: c.SENTRY_DSN,
    push: { publicKey: c.VAPID_PUBLIC_KEY, privateKey: c.VAPID_PRIVATE_KEY, subject: c.VAPID_SUBJECT },
    s3: { endpoint: c.S3_ENDPOINT, region: c.S3_REGION ?? 'auto', bucket: c.S3_BUCKET, accessKeyId: c.S3_ACCESS_KEY_ID, secretAccessKey: c.S3_SECRET_ACCESS_KEY },
    cloudinary: {
      cloudName: c.CLOUDINARY_CLOUD_NAME,
      apiKey: c.CLOUDINARY_API_KEY,
      apiSecret: c.CLOUDINARY_API_SECRET,
    },
  };
};

export const config = parseConfig(process.env);
