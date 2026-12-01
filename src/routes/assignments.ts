import { Router } from 'express';
import {
  closeAssignment,
  createAssignment,
  getStudentSubmission,
  listStudentAssignments,
  listTutorAssignments,
  listTutorSubmissions,
  saveStudentSubmission,
  setSubmissionGrade,
  updateAssignment,
} from '../controllers/assignments.js';
import { requireActiveMember, requireAuth, requirePermission, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { createAssignmentSchema, gradeSchema, submissionSchema, updateAssignmentSchema } from '../schemas/assignments.js';

const router = Router();
const read = [requireAuth, requirePermission('tutor.classes.read')];
const manage = [requireAuth, requirePermission('tutor.classes.manage')];
const member = [requireAuth, requireActiveMember, requireRole('member')];

router.get('/tutor/classes/:id/assignments', ...read, listTutorAssignments);
router.post('/tutor/classes/:id/assignments', ...manage, validate(createAssignmentSchema), createAssignment);
router.patch('/tutor/classes/:id/assignments/:assignmentId', ...manage, validate(updateAssignmentSchema), updateAssignment);
router.delete('/tutor/classes/:id/assignments/:assignmentId', ...manage, closeAssignment);
router.get('/tutor/classes/:id/assignments/:assignmentId/submissions', ...read, listTutorSubmissions);
router.patch(
  '/tutor/classes/:id/assignments/:assignmentId/submissions/:submissionId/grade',
  ...manage,
  validate(gradeSchema),
  setSubmissionGrade
);
router.get('/classes/:id/assignments', ...member, listStudentAssignments);
router.get('/classes/:id/assignments/:assignmentId/submission', ...member, getStudentSubmission);
router.post(
  '/classes/:id/assignments/:assignmentId/submission',
  ...member,
  validate(submissionSchema),
  saveStudentSubmission
);
router.patch(
  '/classes/:id/assignments/:assignmentId/submission',
  ...member,
  validate(submissionSchema),
  saveStudentSubmission
);

export default router;
