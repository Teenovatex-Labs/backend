import { Router } from 'express';
import {
  archiveClass,
  classAttendanceMatrix,
  classProgress,
  confirmSecondPersonPresence,
  createClass,
  createSession,
  deleteSession,
  getClass,
  listClasses,
  listSessions,
  markAttendance,
  regenerateJoinCode,
  updateClass,
  updateSession,
} from '../controllers/tutor.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { createClassSchema, createSessionSchema, updateClassSchema, updateSessionSchema } from '../schemas/tutor.js';
import { z } from 'zod';

const router = Router();
const read = [requireAuth, requirePermission('tutor.classes.read')];
const manage = [requireAuth, requirePermission('tutor.classes.manage')];
const attendanceSchema = z
  .object({
    attendance: z.array(z.object({ user_id: z.string().uuid(), status: z.enum(['present', 'absent', 'excused']) })).min(1),
  })
  .superRefine(({ attendance }, ctx) => {
    if (new Set(attendance.map(({ user_id }) => user_id)).size !== attendance.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['attendance'], message: 'A member may appear only once' });
    }
  });

router.get('/classes', ...read, listClasses);
router.get('/classes/:id', ...read, getClass);
router.post('/classes', ...manage, validate(createClassSchema), createClass);
router.patch('/classes/:id', ...manage, validate(updateClassSchema), updateClass);
router.delete('/classes/:id', ...manage, archiveClass);
router.post('/classes/:id/join-code/regenerate', ...manage, regenerateJoinCode);
router.get('/classes/:id/sessions', ...read, listSessions);
router.post('/classes/:id/sessions', ...manage, validate(createSessionSchema), createSession);
router.patch('/classes/:id/sessions/:sessionId', ...manage, validate(updateSessionSchema), updateSession);
router.delete('/classes/:id/sessions/:sessionId', ...manage, deleteSession);
router.put('/sessions/:id/attendance', ...manage, validate(attendanceSchema), markAttendance);
router.post('/sessions/:id/second-person-confirm', ...read, confirmSecondPersonPresence);
router.get('/classes/:id/attendance', ...read, classAttendanceMatrix);
router.get('/classes/:id/progress', ...read, classProgress);

export default router;
