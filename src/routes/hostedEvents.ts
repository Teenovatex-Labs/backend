import * as program from "../controllers/hostedEvents/program.js";
import { Router } from 'express';
import * as m from '../controllers/hostedEvents/manage.js';
import * as people from '../controllers/hostedEvents/people.js';
import * as p from '../controllers/hostedEvents/public.js';
import * as s from '../controllers/hostedEvents/signing.js';
import { optionalAuth, requireAuth, requirePermission } from '../middleware/auth.js';
import { eventCheckInLimiter, eventLinkLimiter, eventRegisterLimiter, writeLimiter } from '../middleware/rateLimiter.js';
import { attachmentUpload, pdfUpload } from '../middleware/upload.js';
import { validate } from '../middleware/validate.js';
import * as schema from '../schemas/hostedEvents.js';

const router = Router();
const door = m.eventAccess('checkin');
const host = m.eventAccess('cohost');

// Organizers. Registered before the public "/:slug" so "manage" is never read as an event name.
router.use('/manage', requireAuth);
router.get('/manage', m.listManaged);
router.post('/manage', requirePermission('events.manage'), writeLimiter, validate(schema.createHostedEventSchema), m.createHosted);
// Everyone who has ever signed up. Staff only: it spans events an organizer may have no part in.
const staff = requirePermission('events.manage');
router.get('/manage/people', staff, people.showPeople);
router.post('/manage/people/message', staff, writeLimiter, validate(schema.messagePeopleSchema), people.messagePeople);
router.delete('/manage/people/:email', staff, people.forgetPerson);

router.get('/manage/:id', door, m.showManaged);
router.get("/manage/:id/program", host, program.hostProgram);
router.post("/manage/:id/program", host, writeLimiter, validate(program.hostAction), program.hostProgram);
router.patch('/manage/:id', host, validate(schema.updateHostedEventSchema), m.updateHosted);
router.delete('/manage/:id', m.eventAccess('staff'), m.deleteHosted);
router.post('/manage/:id/duplicate', m.eventAccess('staff'), writeLimiter, m.duplicateHosted);
router.post('/manage/:id/cover', host, writeLimiter, attachmentUpload.single('cover'), m.uploadCover);
router.post('/manage/:id/challenge-images', host, writeLimiter, attachmentUpload.single('image'), m.uploadChallengeImage);
router.delete('/manage/:id/challenge-images/:index', host, m.removeChallengeImage);

router.get('/manage/:id/team', host, m.listTeam);
router.post('/manage/:id/team', host, writeLimiter, validate(schema.organizerSchema), m.addOrganizer);
router.delete('/manage/:id/team/:userId', host, m.removeOrganizer);

router.get('/manage/:id/guests', door, m.listGuests);
router.get('/manage/:id/submissions', host, m.listSubmissions);
router.post('/manage/:id/guests', host, validate(schema.addGuestSchema), m.addGuest);
router.patch('/manage/:id/guests', host, validate(schema.guestStatusSchema), m.setGuestStatus);
router.patch('/manage/:id/guests/:guestId', host, validate(schema.editGuestSchema), m.editGuest);
router.post('/manage/:id/guests/:guestId/resend', host, m.resendTicket);
router.delete('/manage/:id/guests/:guestId', host, m.removeGuest);
router.post('/manage/:id/check-in', door, eventCheckInLimiter, validate(schema.checkInSchema), m.checkIn);
router.delete('/manage/:id/check-in/:guestId', door, m.undoCheckIn);

router.get('/manage/:id/emails', host, m.listCampaigns);
router.post('/manage/:id/emails', host, writeLimiter, validate(schema.campaignSchema), m.createCampaign);
router.get('/manage/:id/emails/audience', host, m.countAudience);
router.post('/manage/:id/emails/retry', host, m.retryFailed);
router.delete('/manage/:id/emails/:campaignId', host, m.cancelCampaign);

router.get('/manage/:id/documents', host, m.listDocuments);
router.post('/manage/:id/documents', host, writeLimiter, pdfUpload.single('file'), m.createDocument);
router.get('/manage/:id/documents/:docId', host, m.showDocument);
router.get('/manage/:id/documents/:docId/file', host, m.documentFile);
router.patch('/manage/:id/documents/:docId', host, validate(schema.documentSchema), m.updateDocument);
router.post('/manage/:id/documents/:docId/send', host, writeLimiter, m.sendDocument);
router.delete('/manage/:id/documents/:docId', host, m.deleteDocument);
router.get('/manage/:id/signatures/:signatureId/file', host, m.signedFile);
router.post('/manage/:id/signatures/:signatureId/remind', host, m.remindSignature);
router.post('/manage/:id/signatures/:signatureId/link', host, m.signatureLink);
router.post('/manage/:id/signatures/:signatureId/void', host, m.voidSignature);

// Emailed links: the token is the key, so failures are limited to stop guessing.
router.use(['/ticket/:token', '/sign/:token', '/stop/:token'], eventLinkLimiter);
router.post('/stop/:token', p.stopEmails);
router.get('/ticket/:token', p.showTicket);
router.get("/ticket/:token/program", program.ticketProgram);
router.post("/ticket/:token/program", writeLimiter, validate(program.ticketAction), program.ticketProgram);
router.post('/ticket/:token/start', writeLimiter, p.startChallenge);
router.put('/ticket/:token/submission', writeLimiter, validate(schema.submissionSchema), p.saveSubmission);
router.get('/ticket/:token/qr.png', p.ticketQr);
router.get('/ticket/:token/event.ics', p.ticketCalendar);
router.post('/ticket/:token/reply', validate(schema.replySchema), p.replyTicket);
router.post('/ticket/:token/feedback', validate(schema.feedbackSchema), p.leaveFeedback);
router.get('/sign/:token', s.showSigning);
router.get('/sign/:token/file', s.signingFile);
router.post('/sign/:token', validate(schema.signSchema), s.sign);
router.post('/sign/:token/decline', validate(schema.declineSchema), s.declineSigning);

router.get('/', p.listPublic);
router.get('/calendar/public.ics', p.publicSchedule);
router.get('/:slug', p.showPublic);
router.get('/:slug/event.ics', p.publicCalendar);
router.post('/:slug/register', eventRegisterLimiter, optionalAuth, validate(schema.registerSchema), p.register);

export default router;
