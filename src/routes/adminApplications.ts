import { Router } from 'express';
import * as c from '../controllers/adminApplications.js';
import { reviewerLink } from '../controllers/applicationAttachments.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { bulkEmailPreviewSchema, clarificationSchema, interviewInviteSchema, decisionEmailCopySchema, decisionEmailPreviewSchema, decisionSchema, reverseSchema, reviewSchema, secondReviewSchema, sendDecisionsSchema } from '../schemas/admissions.js';

const router = Router();
router.use(requireAuth, requirePermission('applications.review'));

router.get('/', c.listApplications);
router.get('/stats', c.applicationStats);
router.post('/send-decisions', requirePermission('applications.window'), validate(sendDecisionsSchema), c.sendDecisionsNow);
router.post('/email-preview', validate(bulkEmailPreviewSchema), c.previewBulkEmail);
router.get('/:id', c.getApplication);
router.get('/:id/attachments/:attId/link', reviewerLink);
router.post('/:id/summary', c.summariseApplication);
router.post('/:id/evidence', c.evidenceForApplication);
router.post('/:id/claim', c.claimApplication);
router.post('/:id/review', validate(reviewSchema), c.saveReview);
router.post('/:id/second-review', validate(secondReviewSchema), c.assignSecondReviewer);
router.post('/:id/clarification', validate(clarificationSchema), c.askClarification);
router.post('/:id/interview-invite', validate(interviewInviteSchema), c.inviteToInterview);
router.post('/:id/decision', validate(decisionSchema), c.decide);
router.post('/:id/email-preview', validate(decisionEmailPreviewSchema), c.previewDecisionEmail);
router.post('/:id/send-now', validate(decisionEmailCopySchema), c.sendDecisionNow);
router.post('/:id/signup-link', requirePermission('applications.window'), c.newSignupLink);
router.post('/:id/resend-acceptance', requirePermission('applications.window'), validate(decisionEmailCopySchema), c.resendAcceptance);
router.post('/:id/waitlist-offer', c.offerWaitlistPlace);
router.post('/:id/reverse', validate(reverseSchema), c.reverse);

export default router;
