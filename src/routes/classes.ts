import { Router } from 'express';
import { getClassChatForStaff } from '../controllers/messages.js';
import { joinClass, listMyClasses, getMyClass, listRoster, approveEnrollment, removeEnrollment } from '../controllers/classes.js';
import { myAttendance } from '../controllers/tutor.js';
import { requireActiveMember, requireAuth, requirePermission, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { joinClassSchema } from '../schemas/classes.js';

const router = Router();
const member = [requireAuth, requireActiveMember, requireRole('member')];

router.post('/classes/join', ...member, validate(joinClassSchema), joinClass);
router.get('/classes/mine', ...member, listMyClasses);
router.get('/classes/:id', ...member, getMyClass);
router.get('/classes/:id/my-attendance', ...member, myAttendance);
router.get('/tutor/classes/:id/roster', requireAuth, requirePermission('tutor.classes.read'), listRoster);
router.post('/tutor/classes/:id/roster/:userId/approve', requireAuth, requirePermission('tutor.classes.manage'), approveEnrollment);
router.post('/tutor/classes/:id/roster/:userId/remove', requireAuth, requirePermission('tutor.classes.manage'), removeEnrollment);
router.get('/admin/classes/:id/chat', requireAuth, requirePermission('staff.access'), getClassChatForStaff);

export default router;
