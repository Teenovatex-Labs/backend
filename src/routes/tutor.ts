import { Router } from 'express';
import {
  archiveClass,
  createClass,
  createSession,
  deleteSession,
  getClass,
  listClasses,
  listSessions,
  regenerateJoinCode,
  updateClass,
  updateSession,
} from '../controllers/tutor.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { createClassSchema, createSessionSchema, updateClassSchema, updateSessionSchema } from '../schemas/tutor.js';

const router = Router();
const read = [requireAuth, requirePermission('tutor.classes.read')];
const manage = [requireAuth, requirePermission('tutor.classes.manage')];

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

export default router;
