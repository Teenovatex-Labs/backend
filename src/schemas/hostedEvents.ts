import { z } from 'zod';

const isoDate = z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Enter a valid date and time');
const email = z.string().trim().toLowerCase().email('Enter a valid email address').max(200);
const secureUrl = z.string().trim().url().max(2000).refine((value) => value.startsWith('https://'), 'Use an https link');
const personName = z.string().trim().min(2, 'Enter a full name').max(100);
const timezone = z.string().max(60).refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'Unknown time zone');

const question = z.object({
  id: z.string().regex(/^[\w-]{1,40}$/),
  label: z.string().trim().min(2, 'Every question needs a label').max(200),
  type: z.enum(['text', 'long', 'select', 'multi', 'checkbox', 'phone', 'link']),
  hint: z.string().trim().max(200).optional(),
  required: z.boolean(),
  options: z.array(z.string().trim().min(1).max(100).regex(/^[^\n]*$/)).max(20).optional(),
}).refine((q) => (q.type !== 'select' && q.type !== 'multi') || (q.options?.length ?? 0) >= 2, 'A choice question needs at least two options');
export type Question = z.infer<typeof question>;

const eventFields = {
  kind: z.enum(['event', 'challenge']).default('event'),
  title: z.string().trim().min(3, 'Give it a title (3+ characters)').max(120),
  description: z.string().trim().max(6000),
  starts_at: isoDate,
  ends_at: isoDate.nullable().optional(),
  timezone: timezone.optional(),
  location: z.string().trim().max(300).nullable().optional(),
  capacity: z.number().int().positive().max(100_000).nullable().optional(),
  audience: z.enum(['global', 'teenovators']).default('global'),
};
export const createHostedEventSchema = z.object({ ...eventFields, description: eventFields.description.default('') });
export const updateHostedEventSchema = z.object({
  ...eventFields,
  challenge_brief: z.string().trim().max(12000).nullable(),
  challenge_rules: z.string().trim().max(8000).nullable(),
  judging_criteria: z.string().trim().max(8000).nullable(),
  prizes: z.string().trim().max(5000).nullable(),
  submission_guide: z.string().trim().max(8000).nullable(),
  launch_prompt: z.string().trim().max(4000).nullable(),
  launch_locked: z.boolean(),
  require_repo: z.boolean(),
  require_demo: z.boolean(),
  allow_resubmission: z.boolean(),
  max_team_size: z.number().int().min(1).max(20),
  submission_deadline: isoDate.nullable(),
  submission_mode: z.enum(['internal', 'external']),
  submission_link: secureUrl.nullable(),
  hide_location: z.boolean(),
  cover_url: z.null(), // set by uploading; this only removes it
  status: z.enum(['draft', 'published', 'cancelled']),
  listed: z.boolean(),
  registration_open: z.boolean(),
  approval_required: z.boolean(),
  waitlist_all: z.boolean(),
  waitlist_enabled: z.boolean(),
  questions: z.array(question).max(30).refine((qs) => new Set(qs.map((q) => q.id)).size === qs.length, 'Two questions share an id'),
  auto_reminders: z.boolean(),
  sign_reminder_days: z.number().int().min(0).max(30),
  feedback_email: z.boolean(),
  show_guests: z.boolean(),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use letters, numbers and dashes in the link').min(3, 'The link needs at least 3 characters').max(80),
  // Whether to email guests when the time or place changes.
  notify: z.boolean(),
  confirm_live_conversion: z.boolean(),
}).partial();

const guardianRule = (v: { is_minor: boolean; email: string; guardian_name?: string; guardian_email?: string }, ctx: z.RefinementCtx) => {
  if (!v.is_minor) return;
  if (!v.guardian_name || !v.guardian_email) ctx.addIssue({ code: 'custom', message: 'Add a parent or guardian’s name and email' });
  else if (v.guardian_email === v.email) ctx.addIssue({ code: 'custom', message: 'Use your parent or guardian’s own email address, not yours' });
};
const answers = z.record(z.string().max(2000)).default({});
const person = { full_name: personName, email, is_minor: z.boolean(), guardian_name: personName.optional(), guardian_email: email.optional() };
export const registerSchema = z.object({
  ...person,
  answers,
  show_name: z.boolean().default(false),
  // Honeypot: always empty for real people.
  website: z.string().max(200).optional(),
}).superRefine(guardianRule);
export const addGuestSchema = z.object({ ...person, status: z.enum(['approved', 'invited']) }).superRefine(guardianRule);
export const editGuestSchema = z.object(person).superRefine(guardianRule);
export const guestStatusSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(500), status: z.enum(['approved', 'declined', 'waitlisted', 'cancelled']) });

export const replySchema = z.object({ going: z.boolean(), answers });
export const feedbackSchema = z.object({ rating: z.number().int().min(1).max(5), text: z.string().trim().max(2000).optional() });
export const submissionSchema = z.object({
  title: z.string().trim().min(3).max(150),
  description: z.string().trim().min(20).max(6000),
  project_url: secureUrl,
  repo_url: secureUrl.optional(),
  demo_url: secureUrl.optional(),
  proof: z.string().trim().min(5).max(3000),
  teammates: z.array(email).max(19).default([]),
  launch_code: z.string().trim().max(100).optional(),
});
export const checkInSchema = z.object({ code: z.string().trim().max(300).optional(), guest_id: z.string().uuid().optional(), override: z.boolean().default(false) }).refine((v) => v.code || v.guest_id, 'Scan or choose a guest');
export const organizerSchema = z.object({ email, role: z.enum(['cohost', 'checkin']), listed: z.boolean().default(false) });

export const AUDIENCES = ['all', 'approved', 'checked_in', 'pending', 'waitlisted', 'unsigned', 'guardians', 'organizers', 'past'] as const;
export const campaignSchema = z.object({
  audience: z.enum(AUDIENCES),
  subject: z.string().trim().min(3, 'Write a subject').max(150),
  body: z.string().trim().min(5, 'Write a message').max(5000),
  send_at: isoDate.optional(),
  repeat_days: z.number().int().min(1).max(30).optional(),
  repeat_until: isoDate.optional(),
  // Sends one copy to whoever is writing it, and nothing else.
  test: z.boolean().optional(),
  // Where the test goes; the writer's own address if empty.
  test_to: email.optional(),
});

const unit = z.number().min(0).max(1);
export const documentSchema = z.object({
  title: z.string().trim().min(3, 'Name the document').max(120),
  signer: z.enum(['guest', 'guardian_if_minor']),
  required: z.boolean(),
  fields: z.array(z.object({
    id: z.string().regex(/^[\w-]{1,40}$/),
    type: z.enum(['signature', 'initials', 'name', 'date', 'text', 'checkbox']),
    page: z.number().int().min(0).max(29),
    x: unit, y: unit, w: unit.refine((n) => n > 0), h: unit.refine((n) => n > 0),
    label: z.string().trim().max(80).optional(),
    required: z.boolean(),
  }).refine((f) => f.x + f.w <= 1.001 && f.y + f.h <= 1.001, 'A field is off the page')).max(60)
    .refine((f) => new Set(f.map((x) => x.id)).size === f.length, 'Two fields share an id'),
}).partial();

const png = z.string().max(80_000).regex(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/, 'Draw or type your signature');
export const signSchema = z.object({
  name: personName,
  consent: z.literal(true, { errorMap: () => ({ message: 'Please agree to sign electronically' }) }),
  signature: png,
  initials: png.optional(),
  values: z.record(z.string().max(500)).default({}),
});
export const declineSchema = z.object({ reason: z.string().trim().max(500).optional() });

export const messagePeopleSchema = z.object({
  emails: z.array(email).max(2000).default([]),
  subject: z.string().trim().min(3, 'Write a subject').max(150),
  body: z.string().trim().min(5, 'Write a message').max(5000),
  test_to: email.optional(),
  test: z.boolean().default(false),
}).refine((m) => m.test || m.emails.length > 0, 'Choose at least one person');
