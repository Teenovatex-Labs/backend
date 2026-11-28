import { Router } from 'express';
import { createAccessInvite, listAccess, revokeAccessInvite } from '../controllers/access.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { createAccessInviteSchema } from '../schemas/access.js';

const router = Router();

router.use(requireAuth, requirePermission('access.manage'));
router.get('/', listAccess);
router.post('/invites', validate(createAccessInviteSchema), createAccessInvite);
router.delete('/invites/:id', revokeAccessInvite);

export default router;
