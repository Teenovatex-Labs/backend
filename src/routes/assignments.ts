import { Router } from 'express';
import { closeAssignment, createAssignment, listStudentAssignments, listTutorAssignments, updateAssignment } from '../controllers/assignments.js';
import { requireActiveMember, requireAuth, requirePermission, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { createAssignmentSchema, updateAssignmentSchema } from '../schemas/assignments.js';

const router = Router();
const read = [requireAuth, requirePermission('tutor.classes.read')];
const manage = [requireAuth, requirePermission('tutor.classes.manage')];
const member = [requireAuth, requireActiveMember, requireRole('member')];

router.get('/tutor/classes/:id/assignments', ...read, listTutorAssignments);
router.post('/tutor/classes/:id/assignments', ...manage, validate(createAssignmentSchema), createAssignment);
router.patch('/tutor/classes/:id/assignments/:assignmentId', ...manage, validate(updateAssignmentSchema), updateAssignment);
router.delete('/tutor/classes/:id/assignments/:assignmentId', ...manage, closeAssignment);
router.get('/classes/:id/assignments', ...member, listStudentAssignments);

export default router;
