import { Router } from 'express';
import * as g from '../controllers/games.js';
import { gameAnswerLimiter, gameJoinLimiter, gamePinLimiter } from '../middleware/rateLimiter.js';
import { validate } from '../middleware/validate.js';

const router = Router();

// Answers depend on who is asking, so nothing here may be cached.
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
router.get('/:event/me', g.showMe);
router.post('/:event/join', gameJoinLimiter, validate(g.joinSchema), g.join);
router.post('/:event/typing', gameAnswerLimiter, validate(g.typingSchema), g.isTyping);
router.post('/:event/next', gameAnswerLimiter, g.nextQuestion);
router.post('/:event/answer', gameAnswerLimiter, validate(g.answerSchema), g.answer);
router.get('/:event/result', g.result);
router.get('/:event/board', g.board);
router.post('/:event/host/login', gamePinLimiter, validate(g.pinSchema), g.hostLogin);
router.get('/:event/host', g.requireHost, g.showHost);
router.post('/:event/host', g.requireHost, validate(g.hostSchema), g.hostAction);

export default router;
