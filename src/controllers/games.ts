import crypto from 'node:crypto';
import type { GamePlayer, GameSession } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { games } from '../content/games/index.js';
import { prisma } from '../db.js';
import { HttpError } from '../lib/errors.js';
import { checkNickname, nicknameKey, numbered } from '../lib/games/nickname.js';
import { byRank, mark, pointsFor, shuffled, strengthOf, TIME_LIMIT_MS } from '../lib/games/rules.js';
import type { Game, GameQuestion } from '../lib/games/types.js';

export const joinSchema = z.object({ nickname: z.string().max(100) });
export const answerSchema = z.object({ question: z.string().max(40), option: z.number().int().min(0).max(9).nullable() });
export const typingSchema = z.object({ id: z.string().regex(/^[a-z0-9-]{8,40}$/) });
export const pinSchema = z.object({ pin: z.string().min(1).max(100) });
export const hostSchema = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['open', 'start', 'close', 'reveal']) }),
  // Move everyone who is behind up to this question number. One past the last finishes the questions.
  z.object({ action: z.literal('next'), to: z.number().int().min(2).max(100) }),
  z.object({ action: z.literal('hide'), player: z.string().uuid(), hidden: z.boolean() }),
  z.object({ action: z.literal('reset'), player: z.string().uuid() }),
  z.object({ action: z.literal('clear'), confirm: z.literal('CLEAR') }),
]);

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const isConflict = (e: unknown) => (e as { code?: string })?.code === 'P2002';
const HOST_HOURS = 12;

const readCookie = (req: Request, name: string) => {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
};
const setCookie = (res: Response, name: string, value: string, hours: number) =>
  res.cookie(name, value, { httpOnly: true, secure: config.isProduction, sameSite: 'lax', path: '/api/v1/games', maxAge: hours * 3_600_000 });

const gameOf = (req: Request): Game => {
  const game = games.get(String(req.params.event));
  if (!game) throw new HttpError(404, 'NOT_FOUND', 'We could not find that game.');
  return game;
};
const sessionOf = (game: Game) => prisma.gameSession.upsert({ where: { event: game.event }, create: { event: game.event }, update: {} });

const playerOf = async (req: Request, session: GameSession) => {
  const token = readCookie(req, `tx_game_${session.event}`);
  const player = token ? await prisma.gamePlayer.findUnique({ where: { token_hash: sha(token) } }) : null;
  return player?.session_id === session.id ? player : null;
};
const needPlayer = async (req: Request, session: GameSession) => {
  const player = await playerOf(req, session);
  if (!player) throw new HttpError(401, 'NO_PLAYER', 'Choose a nickname to play.');
  return player;
};
const needLive = (session: GameSession) => {
  if (session.status === 'live') return;
  if (session.status === 'ended' || session.status === 'revealed') throw new HttpError(409, 'GAME_ENDED', 'The quiz has closed.');
  throw new HttpError(409, 'NOT_STARTED', 'The quiz has not started yet.');
};

const answersOf = (player: GamePlayer) => prisma.gameAnswer.findMany({ where: { player_id: player.id } });
/** The first question this player has not answered: the ten in order, then the promise. */
const currentOf = (game: Game, answered: { question_id: string }[]) => {
  const done = new Set(answered.map((a) => a.question_id));
  return [...game.questions, game.promise].find((q) => !done.has(q.id));
};
const optionsFor = (game: Game, q: GameQuestion, player: GamePlayer) => (q === game.promise ? q.options : shuffled(q, player.token_hash));

export const showMe = async (req: Request, res: Response) => {
  const game = gameOf(req);
  const session = await sessionOf(game);
  const player = await playerOf(req, session);
  const current = player && currentOf(game, await answersOf(player));
  // `question` lets a phone notice that the host has moved the room on.
  res.json({ status: session.status, player: player && { nickname: player.nickname, finished: !!player.finished_at, done: !current, question: current?.id ?? null } });
};

export const join = async (req: Request, res: Response) => {
  const game = gameOf(req);
  const session = await sessionOf(game);
  // One play per device: joining again returns the same player.
  const existing = await playerOf(req, session);
  if (existing) return void res.json({ nickname: existing.nickname });
  if (session.status !== 'open' && session.status !== 'live') throw new HttpError(409, 'NOT_OPEN', 'Joining is closed right now.');

  const checked = checkNickname(req.body.nickname);
  if (!checked.ok) throw new HttpError(400, 'BAD_NICKNAME', checked.message);
  const token = crypto.randomBytes(32).toString('base64url');
  for (let n = 1; n <= 200; n++) {
    const nickname = numbered(checked.name, n);
    try {
      await prisma.gamePlayer.create({ data: { session_id: session.id, nickname, nickname_key: nicknameKey(nickname), token_hash: sha(token) } });
      setCookie(res, `tx_game_${session.event}`, token, 24 * 7);
      return void res.status(201).json({ nickname });
    } catch (e) {
      if (!isConflict(e)) throw e;
    }
  }
  throw new HttpError(409, 'NICKNAME_TAKEN', 'That nickname is very popular. Try another one.');
};

/** Sends the current question and starts its clock. Asking again (a refresh) does not restart the clock. */
export const nextQuestion = async (req: Request, res: Response) => {
  const game = gameOf(req);
  const session = await sessionOf(game);
  const player = await needPlayer(req, session);
  const q = currentOf(game, await answersOf(player));
  if (!q) return void res.json({ done: true });
  const scored = q !== game.promise;
  // Someone who answered all ten may still make their promise after the quiz closes.
  if (scored) needLive(session);

  const now = new Date();
  const first = await prisma.gamePlayer.updateMany({ where: { id: player.id, served_at: null }, data: { served_at: now } });
  const served = first.count ? now : ((await prisma.gamePlayer.findUnique({ where: { id: player.id } }))?.served_at ?? now);
  res.json({
    id: q.id, number: scored ? game.questions.indexOf(q) + 1 : null, total: game.questions.length,
    chapter: q.chapter, theme: q.theme, picture: q.picture, scene: q.scene, question: q.question,
    options: optionsFor(game, q, player).map((o) => o.text),
    limit_ms: scored ? TIME_LIMIT_MS : null,
    remaining_ms: scored ? Math.max(0, TIME_LIMIT_MS - (now.getTime() - served.getTime())) : null,
  });
};

export const answer = async (req: Request, res: Response) => {
  const game = gameOf(req);
  const { question, option } = req.body as z.infer<typeof answerSchema>;
  const session = await sessionOf(game);
  const player = await needPlayer(req, session);
  const all = [...game.questions, game.promise];
  const q = all.find((x) => x.id === question);
  if (!q) throw new HttpError(400, 'BAD_QUESTION', 'That question is not in this quiz.');
  const reply = () => res.json({ feedback: q.feedback, next_picture: all[all.indexOf(q) + 1]?.picture ?? null });

  const answered = await answersOf(player);
  // A retry, or a second tap. The first answer stands.
  if (answered.some((a) => a.question_id === q.id)) return void reply();
  const scored = q !== game.promise;
  if (scored) needLive(session);
  if (currentOf(game, answered)?.id !== q.id || !player.served_at) throw new HttpError(409, 'NOT_CURRENT', 'That is not your current question.');
  const options = optionsFor(game, q, player);
  if (option !== null && !options[option]) throw new HttpError(400, 'BAD_ANSWER', 'Choose one of the answers.');
  if (!scored && option === null) throw new HttpError(400, 'BAD_ANSWER', 'Choose one promise.');

  const m = scored
    ? mark(options, option, Date.now() - player.served_at.getTime())
    : { answer_id: options[option!]!.id, weight: 0, time_ms: 0 };
  const last = q === game.questions.at(-1);
  try {
    await prisma.$transaction([
      prisma.gameAnswer.create({ data: { player_id: player.id, question_id: q.id, ...m } }),
      prisma.gamePlayer.update({
        where: { id: player.id },
        data: { served_at: null, ...(scored && { score: { increment: pointsFor(m.weight, m.time_ms) }, full_marks: { increment: m.weight === 100 ? 1 : 0 }, total_ms: { increment: m.time_ms } }), ...(last && { finished_at: new Date() }) },
      }),
    ]);
  } catch (e) {
    // Two copies arrived together: the database kept one.
    if (!isConflict(e)) throw e;
  }
  reply();
};

/** Everyone who answered at least one question, best first. */
const standings = async (session: GameSession) =>
  (await prisma.gamePlayer.findMany({ where: { session_id: session.id, total_ms: { gt: 0 } } })).sort(byRank);
const shownName = (p: GamePlayer) => (p.hidden ? 'Name hidden' : p.nickname);
const topThree = (ranked: GamePlayer[]) => ranked.slice(0, 3).map((p) => ({ nickname: shownName(p), score: p.score }));

export const result = async (req: Request, res: Response) => {
  const game = gameOf(req);
  const session = await sessionOf(game);
  const player = await needPlayer(req, session);
  const closed = session.status === 'ended' || session.status === 'revealed';
  if (!player.finished_at && !closed) throw new HttpError(409, 'NOT_FINISHED', 'Finish the questions first.');
  const answers = await answersOf(player);
  const promise = answers.find((a) => a.question_id === game.promise.id);
  const base = {
    nickname: player.nickname, score: player.score, strength: strengthOf(game, answers),
    note: player.score < game.encouragement.below ? game.encouragement.line : null,
    promise: game.promise.options.find((o) => o.id === promise?.answer_id)?.text ?? null,
  };
  if (session.status !== 'revealed') return void res.json({ ...base, board: null });
  const ranked = await standings(session);
  const place = ranked.findIndex((p) => p.id === player.id) + 1;
  res.json({ ...base, board: { top: topThree(ranked), place: place || null, of: ranked.length, claim_code: place >= 1 && place <= 3 ? player.claim_code : null } });
};

const counts = async (session: GameSession) => {
  const [joined, finished] = await Promise.all([
    prisma.gamePlayer.count({ where: { session_id: session.id } }),
    prisma.gamePlayer.count({ where: { session_id: session.id, finished_at: { not: null } } }),
  ]);
  return { joined, finished };
};

// Who is choosing a nickname right now: a random id per phone and when it last typed, never what was typed.
// Kept in memory because it only matters for a few seconds and the API runs as one process.
const TYPING_MS = 6000;
const typing = new Map<string, Map<string, number>>();
const typingNow = (event: string) => {
  const seen = typing.get(event);
  for (const [id, at] of seen ?? []) if (Date.now() - at > TYPING_MS) seen!.delete(id);
  return seen?.size ?? 0;
};
export const isTyping = (req: Request, res: Response) => {
  const { event } = gameOf(req);
  typingNow(event);
  const seen = typing.get(event) ?? new Map<string, number>();
  typing.set(event, seen);
  if (seen.has(req.body.id) || seen.size < 500) seen.set(req.body.id, Date.now());
  res.json({ ok: true });
};

/** The projector. What it may show depends on the stage: no scores between closing and the reveal. */
export const board = async (req: Request, res: Response) => {
  const game = gameOf(req);
  const session = await sessionOf(game);
  const { status } = session;
  const revealed = status === 'revealed';
  const rows = await prisma.gamePlayer.findMany({ where: { session_id: session.id }, include: { _count: { select: { answers: true } } } });
  const ranked = rows.filter((p) => p.total_ms > 0).sort(byRank);
  // A stable key that is not the player's id.
  const key = (p: GamePlayer) => sha(`board:${p.id}`).slice(0, 10);
  const line = (p: (typeof rows)[number]) => ({
    key: key(p), nickname: shownName(p), score: p.score, answered: Math.min(p._count.answers, game.questions.length),
    finished: !!p.finished_at, thinking: !!p.served_at && !p.finished_at,
  });
  const playing = status === 'live';
  res.json({
    status, joined: rows.length, finished: rows.filter((p) => p.finished_at).length,
    total: game.questions.length,
    typing: status === 'open' || playing ? typingNow(game.event) : 0,
    thinking: playing ? rows.filter((p) => p.served_at && !p.finished_at).length : 0,
    answers: playing ? rows.reduce((n, p) => n + Math.min(p._count.answers, game.questions.length), 0) : 0,
    newest: status === 'open' || playing ? [...rows].sort((a, b) => b.created_at.getTime() - a.created_at.getTime()).filter((p) => !p.hidden).slice(0, 60).map((p) => ({ key: key(p), nickname: p.nickname })) : [],
    leaders: playing ? ranked.slice(0, 8).map(line) : [],
    top: revealed ? topThree(ranked) : null,
    rest: revealed ? ranked.slice(3, 10).map((p) => ({ nickname: shownName(p), score: p.score })) : [],
  });
};

// ---- Host ----------------------------------------------------------------------------------------------------

const sign = (event: string, expires: number) => crypto.createHmac('sha256', config.jwt.access).update(`game-host:${event}:${expires}:${config.gamesHostPin}`).digest('base64url');
const same = (a: string, b: string) => crypto.timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));

export const hostLogin = (req: Request, res: Response) => {
  const game = gameOf(req);
  if (!same(req.body.pin, config.gamesHostPin)) throw new HttpError(401, 'WRONG_PIN', 'That PIN is not right.');
  const expires = Date.now() + HOST_HOURS * 3_600_000;
  setCookie(res, `tx_host_${game.event}`, `${expires}.${sign(game.event, expires)}`, HOST_HOURS);
  res.json({ ok: true });
};

export const requireHost = (req: Request, _res: Response, next: NextFunction) => {
  const game = gameOf(req);
  const [expires, signature] = (readCookie(req, `tx_host_${game.event}`) ?? '').split('.');
  if (!signature || !(Number(expires) > Date.now()) || !same(signature, sign(game.event, Number(expires)))) {
    throw new HttpError(401, 'HOST_ONLY', 'Enter the host PIN.');
  }
  next();
};

/** Each winner gets a different four-digit code. A code already given is kept. */
const giveCodes = async (session: GameSession) => {
  const winners = (await standings(session)).slice(0, 3);
  const used = new Set(winners.map((w) => w.claim_code));
  for (const w of winners) {
    if (w.claim_code) continue;
    let code: string;
    do code = String(crypto.randomInt(1000, 10_000)); while (used.has(code));
    used.add(code);
    await prisma.gamePlayer.update({ where: { id: w.id }, data: { claim_code: code } });
  }
};

const hostView = async (game: Game) => {
  const session = await sessionOf(game);
  const players = await prisma.gamePlayer.findMany({ where: { session_id: session.id }, include: { answers: { select: { question_id: true, answer_id: true } } }, orderBy: { created_at: 'desc' } });
  const scored = new Set(game.questions.map((q) => q.id));
  const doneBy = (p: (typeof players)[number]) => p.answers.filter((a) => scored.has(a.question_id)).length;
  // The question most of the room is on: the middle player among those still going.
  const places = players.filter((p) => !p.finished_at).map(doneBy).sort((a, b) => a - b);
  const number = session.status === 'live' && places.length ? places[Math.floor((places.length - 1) / 2)]! + 1 : null;
  const q = number === null ? undefined : game.questions[number - 1];
  const picks = q && players.flatMap((p) => p.answers.filter((a) => a.question_id === q.id));
  const question = q && picks ? {
    number, total: game.questions.length, scene: q.scene, text: q.question, answered: picks.length,
    options: q.options.map((o) => ({ text: o.text, count: picks.filter((a) => a.answer_id === o.id).length })),
  } : null;
  const over = session.status === 'ended' || session.status === 'revealed';
  const winners = over ? (await standings(session)).slice(0, 3).map((p) => ({ nickname: p.nickname, score: p.score, claim_code: session.status === 'revealed' ? p.claim_code : null })) : null;
  return {
    status: session.status, ...(await counts(session)), winners, question,
    players: players.map((p) => ({ id: p.id, nickname: p.nickname, hidden: p.hidden, finished: !!p.finished_at, answered: doneBy(p) })),
  };
};

/** Moves everyone who is behind up to question `to`. What they had not answered scores 0, as if time ran out. */
const moveOn = async (game: Game, session: GameSession, to: number) => {
  const passed = game.questions.slice(0, to - 1);
  const players = await prisma.gamePlayer.findMany({ where: { session_id: session.id, finished_at: null }, include: { answers: { select: { question_id: true } } } });
  for (const p of players) {
    const has = new Set(p.answers.map((a) => a.question_id));
    const missed = passed.filter((q) => !has.has(q.id));
    if (!missed.length) continue;
    await prisma.$transaction(async (tx) => {
      // An answer that lands at the same moment keeps its place: duplicates are skipped and not charged for.
      const { count } = await tx.gameAnswer.createMany({ data: missed.map((q) => ({ player_id: p.id, question_id: q.id, answer_id: null, weight: 0, time_ms: TIME_LIMIT_MS })), skipDuplicates: true });
      await tx.gamePlayer.update({
        where: { id: p.id },
        data: { total_ms: { increment: count * TIME_LIMIT_MS }, ...(count && { served_at: null }), ...(passed.length === game.questions.length && { finished_at: new Date() }) },
      });
    });
  }
};

export const showHost = async (req: Request, res: Response) => void res.json(await hostView(gameOf(req)));

export const hostAction = async (req: Request, res: Response) => {
  const game = gameOf(req);
  const session = await sessionOf(game);
  const b = req.body as z.infer<typeof hostSchema>;
  const set = (data: Partial<GameSession>) => prisma.gameSession.update({ where: { id: session.id }, data });
  const mine = 'player' in b ? { id: b.player, session_id: session.id } : undefined;
  if (b.action === 'open') await set({ status: 'open' });
  if (b.action === 'start') await set({ status: 'live', started_at: session.started_at ?? new Date(), ended_at: null });
  if (b.action === 'close') await set({ status: 'ended', ended_at: new Date() });
  if (b.action === 'reveal') {
    // Answers stop first, so the winners cannot change while codes are given out.
    const ended = await set({ status: 'ended', ended_at: session.ended_at ?? new Date() });
    await giveCodes(ended);
    await set({ status: 'revealed' });
  }
  if (b.action === 'next') {
    needLive(session);
    await moveOn(game, session, b.to);
  }
  if (b.action === 'hide') await prisma.gamePlayer.updateMany({ where: mine, data: { hidden: b.hidden } });
  if (b.action === 'reset') {
    await prisma.gamePlayer.deleteMany({ where: mine });
    if (session.status === 'revealed') await giveCodes(session);
  }
  if (b.action === 'clear') {
    await prisma.$transaction([
      prisma.gamePlayer.deleteMany({ where: { session_id: session.id } }),
      prisma.gameSession.update({ where: { id: session.id }, data: { status: 'closed', started_at: null, ended_at: null } }),
    ]);
  }
  res.json(await hostView(game));
};
