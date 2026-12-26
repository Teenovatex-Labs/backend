import { Router } from 'express';
import { archiveCohort, createCohort, createTestCohort, inviteMember, listCohorts, purgeCohort, releaseCohort, updateCohort } from '../controllers/adminCohorts.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { createCohortSchema, createTestCohortSchema, manualMemberInviteSchema, releaseSchema, updateCohortSchema } from '../schemas/admissions.js';

const router = Router();
router.use(requireAuth, requirePermission('applications.window'));

router.get('/', listCohorts);
router.post('/', validate(createCohortSchema), createCohort);
router.post('/test', validate(createTestCohortSchema), createTestCohort);
router.post('/invite-member', validate(manualMemberInviteSchema), inviteMember);
router.delete('/:id', purgeCohort);
router.post('/:id/archive', archiveCohort);
router.patch('/:id', validate(updateCohortSchema), updateCohort);
router.post('/:id/release', validate(releaseSchema), releaseCohort);

export default router;
