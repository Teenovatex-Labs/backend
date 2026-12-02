import { Router } from 'express';
import {
  approveApproval,
  createAccessInvite,
  createApproval,
  getApproval,
  listAccess,
  listApprovals,
  recordApprovalVetting,
  rejectApproval,
  revokeAccessInvite,
} from '../controllers/access.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  createAccessInviteSchema,
  createRoleApprovalSchema,
  recordVettingSchema,
  rejectRoleApprovalSchema,
} from '../schemas/access.js';

const router = Router();

router.use(requireAuth, requirePermission('access.manage'));
router.get('/', listAccess);
router.post('/invites', validate(createAccessInviteSchema), createAccessInvite);
router.delete('/invites/:id', revokeAccessInvite);

router.get('/approvals', listApprovals);
router.post('/approvals', validate(createRoleApprovalSchema), createApproval);
router.get('/approvals/:id', getApproval);
router.put('/approvals/:id/vetting', validate(recordVettingSchema), recordApprovalVetting);
router.post('/approvals/:id/approve', approveApproval);
router.post('/approvals/:id/reject', validate(rejectRoleApprovalSchema), rejectApproval);

export default router;
