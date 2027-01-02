import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { iwaya } from '../src/content/games/iwaya.js';
import { prisma } from '../src/db.js';
import { checkNickname, numbered } from '../src/lib/games/nickname.js';
import { byRank, mark, shuffled, strengthOf } from '../src/lib/games/rules.js';
import { resetDb } from './helpers.js';

// One server for the whole file. Given the app, supertest opens one per request, and with 60 players at once
// those short-lived ports get reused and requests go astray.
const server = app.listen(0);
afterAll(() => void server.close());

const base = '/api/v1/games/iwaya';
const all = [...iwaya.questions, iwaya.promise];
type Agent = ReturnType<typeof request.agent>;

const hostAgent = async () => {
  const a = request.agent(server);
  await a.post(`${base}/host/login`).send({ pin: '1234' }).expect(200);
  return a;
};
const act = (h: Agent, body: object) => h.post(`${base}/host`).send(body);
const joinAs = async (nickname: string) => {
  const a = request.agent(server);
  const res = await a.post(`${base}/join`).send({ nickname }).expect(201);
  return { a, nickname: res.body.nickname as string };
};
/** Answers the current question by option id, as a phone would: by the position it was shown in. */
const play = async (a: Agent, pick: (q: (typeof all)[number]) => string | null) => {
  const q = (await a.post(`${base}/next`).expect(200)).body;
  const source = all.find((x) => x.id === q.id)!;
  const id = pick(source);
  const option = id === null ? null : q.options.indexOf(source.options.find((o) => o.id === id)!.text);
  return { q, option, res: await a.post(`${base}/answer`).send({ question: q.id, option }).expect(200) };
};

describe('game rules', () => {
  it('has ten questions, each with one full-mark answer, worth 1,000 in all', () => {
    expect(iwaya.questions).toHaveLength(10);
    for (const q of iwaya.questions) expect([q.options.length, q.options.filter((o) => o.w === 100).length]).toEqual([4, 1]);
    expect(iwaya.strengths.flatMap((s) => s.questions).sort()).toEqual(iwaya.questions.map((q) => q.id).sort());
  });

  it('marks an answer, a timeout and a late arrival', () => {
    const o = iwaya.questions[0]!.options;
    expect(mark(o, 1, 9_000)).toEqual({ answer_id: 'classmate', weight: 75, time_ms: 9_000 });
    expect(mark(o, null, 9_000)).toEqual({ answer_id: null, weight: 0, time_ms: 36_000 });
    expect(mark(o, 0, 70_000)).toMatchObject({ weight: 100, time_ms: 36_000 });
    expect(mark(o, 0, 301_000)).toMatchObject({ weight: 0, time_ms: 36_000 });
  });

  it('breaks ties by full-mark answers, then by time', () => {
    const at = new Date(0);
    const p = (id: string, score: number, full_marks: number, total_ms: number) => ({ id, score, full_marks, total_ms, created_at: at });
    const order = [p('slow', 500, 4, 90), p('low', 400, 4, 1), p('fast', 500, 4, 50), p('full', 500, 5, 400)].sort(byRank).map((x) => x.id);
    expect(order).toEqual(['full', 'fast', 'slow', 'low']);
  });

  it('picks the strength by average, and the earlier group on a tie', () => {
    const give = (w: Record<string, number>) => strengthOf(iwaya, Object.entries(w).map(([question_id, weight]) => ({ question_id, weight }))).name;
    expect(give({ q6: 100, q7: 65, q8: 50, q9: 100, q10: 50 })).toBe('The Builder');
    expect(give({ q1: 100, q3: 100, q9: 100, q10: 100 })).toBe('The Starter');
    expect(give({})).toBe('The Starter');
  });

  it('keeps one order per player and varies it between players', () => {
    const q = iwaya.questions[0]!;
    const order = (seed: string) => shuffled(q, seed).map((o) => o.id).join();
    expect(order('a')).toBe(order('a'));
    expect(new Set(Array.from({ length: 50 }, (_, i) => order(`p${i}`))).size).toBeGreaterThan(10);
  });

  it('blocks rude nicknames but not real names', () => {
    for (const n of ['fuck', 'f u c k', 'FuuuCk', 'b1tch', 'sh1t', 'Dick', 'olosho', 'a', 'x'.repeat(17), '08031234567', '<b>hi</b>', '1234']) expect(checkNickname(n).ok, n).toBe(false);
    for (const n of ['Dickson', 'Mumuni', 'Ọláolúwa', 'Odetola', 'Essex', 'Ada 2', 'Koded0214', 'Hassan', 'Ishita']) expect(checkNickname(n).ok, n).toBe(true);
    expect(numbered('sixteen-letters!', 12)).toHaveLength(16);
  });
});

describe('playing', () => {
  let host: Agent;
  beforeEach(async () => {
    await resetDb();
    host = await hostAgent();
  });

  it('needs the PIN to host', async () => {
    await request(server).post(`${base}/host/login`).send({ pin: '9999' }).expect(401);
    await request(server).get(`${base}/host`).expect(401);
    await request(server).post(`${base}/host`).send({ action: 'start' }).expect(401);
    await request(server).get(`${base}/host`).set('Cookie', `tx_host_iwaya=${Date.now() + 9e6}.forged`).expect(401);
  });

  it('opens, waits, then starts', async () => {
    await request(server).post(`${base}/join`).send({ nickname: 'Ada' }).expect(409);
    await act(host, { action: 'open' }).expect(200);
    const { a } = await joinAs('Ada');
    expect((await a.post(`${base}/next`)).body.code).toBe('NOT_STARTED');
    await act(host, { action: 'start' });
    expect((await a.post(`${base}/next`).expect(200)).body.number).toBe(1);
  });

  it('gives one play per device and numbers a repeated nickname', async () => {
    await act(host, { action: 'open' });
    const { a } = await joinAs('Ada');
    expect((await joinAs('ada')).nickname).toBe('ada 2');
    expect((await a.post(`${base}/join`).send({ nickname: 'Other' }).expect(200)).body.nickname).toBe('Ada');
    expect(await prisma.gamePlayer.count()).toBe(2);
  });

  it('keeps the first answer, resumes after a refresh and never sends weights', async () => {
    await act(host, { action: 'start' });
    const { a } = await joinAs('Ada');
    const first = (await a.post(`${base}/next`)).body;
    const again = (await a.post(`${base}/next`)).body;
    expect(again.id).toBe('q1');
    expect(again.options).toEqual(first.options);
    expect(again.remaining_ms).toBeLessThanOrEqual(first.remaining_ms);
    expect(JSON.stringify(first)).not.toMatch(/weight|"w"|feedback|textbooks and YouTube|best/);

    const { option, res } = await play(a, () => 'write');
    expect(Object.keys(res.body).sort()).toEqual(['feedback', 'next_picture']);
    await Promise.all([0, 1, 2, 3].filter((o) => o !== option).map((o) => a.post(`${base}/answer`).send({ question: 'q1', option: o }).expect(200)));
    await a.post(`${base}/answer`).send({ question: 'q5', option: 0 }).expect(409);
    expect(await prisma.gamePlayer.findFirst()).toMatchObject({ score: 20, full_marks: 0 });
    expect(await prisma.gameAnswer.count()).toBe(1);
  });

  it('counts two copies of an answer that arrive together once', async () => {
    await act(host, { action: 'start' });
    const { a } = await joinAs('Ada');
    await a.post(`${base}/next`);
    const sent = await Promise.all(Array.from({ length: 6 }, () => a.post(`${base}/answer`).send({ question: 'q1', option: 0 })));
    expect(sent.map((r) => r.status)).toEqual(Array(6).fill(200));
    const p = await prisma.gamePlayer.findFirstOrThrow({ include: { answers: true } });
    expect(p.answers).toHaveLength(1);
    expect(p.score).toBe(p.answers[0]!.weight);
  });

  it('runs a whole round for 60 players and agrees with a separate calculation', async () => {
    await act(host, { action: 'start' });
    const expected: { nickname: string; score: number; full: number }[] = [];
    await Promise.all(Array.from({ length: 60 }, async (_, i) => {
      const { a, nickname } = await joinAs(`Player ${i}`);
      let score = 0;
      let full = 0;
      for (let n = 0; n < 10; n++) {
        await play(a, (q) => {
          const o = (i * 7 + n * 3 + ((i * n) % 5)) % 9 === 8 ? null : q.options[(i * 7 + n * 3 + ((i * n) % 5)) % 4]!;
          score += o?.w ?? 0;
          full += o?.w === 100 ? 1 : 0;
          return o?.id ?? null;
        });
      }
      await play(a, () => 'help');
      const r = (await a.get(`${base}/result`).expect(200)).body;
      expect(r).toMatchObject({ nickname, score, promise: 'Ask someone for help', board: null });
      expected.push({ nickname, score, full });
    }));
    expect((await request(server).get(`${base}/board`)).body).toMatchObject({ status: 'live', joined: 60, finished: 60, answers: 600, thinking: 0, top: null, rest: [] });
    await act(host, { action: 'reveal' }).expect(200);

    const rows = await prisma.gamePlayer.findMany({ include: { answers: true } });
    const time = new Map(rows.map((r) => [r.nickname, r.answers.reduce((t, x) => t + x.time_ms, 0)]));
    const want = [...expected].sort((x, y) => y.score - x.score || y.full - x.full || time.get(x.nickname)! - time.get(y.nickname)!);
    const top = (await request(server).get(`${base}/board`)).body.top;
    expect(top).toEqual(want.slice(0, 3).map(({ nickname, score }) => ({ nickname, score })));
    const view = (await host.get(`${base}/host`)).body;
    expect(new Set(view.winners.map((w: { claim_code: string }) => w.claim_code)).size).toBe(3);
    for (const w of view.winners) expect(w.claim_code).toMatch(/^\d{4}$/);
  }, 60_000);

  it('shows the projector what each stage allows', async () => {
    const see = async () => (await request(server).get(`${base}/board`).expect(200)).body;
    await act(host, { action: 'open' });
    await request(server).post(`${base}/typing`).send({ id: 'phone-12345' }).expect(200);
    await request(server).post(`${base}/typing`).send({ id: 'phone-12345' }).expect(200);
    await request(server).post(`${base}/typing`).send({ id: 'Ada' }).expect(400);
    const ada = await joinAs('Ada');
    const bola = await joinAs('Bola');
    expect(await see()).toMatchObject({ status: 'open', typing: 1, newest: [{ nickname: 'Bola' }, { nickname: 'Ada' }], leaders: [] });

    await act(host, { action: 'start' });
    await play(ada.a, () => 'classmate');
    await play(bola.a, () => 'textbook');
    await ada.a.post(`${base}/next`);
    const live = await see();
    expect(live).toMatchObject({ thinking: 1, answers: 2, leaders: [{ nickname: 'Bola', score: 100, answered: 1, thinking: false }, { nickname: 'Ada', score: 75, thinking: true }] });
    const ids = (await prisma.gamePlayer.findMany()).map((p) => p.id);
    expect(ids.some((id) => JSON.stringify(live).includes(id))).toBe(false);

    await act(host, { action: 'close' });
    expect(await see()).toMatchObject({ leaders: [], newest: [], top: null, rest: [] });
    await act(host, { action: 'reveal' });
    expect((await see()).top).toEqual([{ nickname: 'Bola', score: 100 }, { nickname: 'Ada', score: 75 }]);
  });

  it('shows the host the question and moves the room on', async () => {
    await act(host, { action: 'next', to: 2 }).expect(409);
    await act(host, { action: 'start' });
    const ada = await joinAs('Ada');
    const bola = await joinAs('Bola');
    const cleo = await joinAs('Cleo');
    await play(ada.a, () => 'textbook');
    await play(ada.a, () => 'nine');
    await bola.a.post(`${base}/next`);
    const view = (await host.get(`${base}/host`)).body;
    expect(view.question).toMatchObject({ number: 1, total: 10, text: 'What do you do first?', answered: 1 });
    expect(view.question.options[0]).toEqual({ text: iwaya.questions[0]!.options[0]!.text, count: 1 });
    expect(JSON.stringify(view)).not.toMatch(/weight|"w"/);

    await act(host, { action: 'next', to: 2 }).expect(200);
    // Ada was already ahead, so nothing changes for her. The late answer does not replace the skipped one.
    expect((await ada.a.get(`${base}/me`)).body.player.question).toBe('q3');
    expect((await bola.a.get(`${base}/me`)).body.player.question).toBe('q2');
    await bola.a.post(`${base}/answer`).send({ question: 'q1', option: 0 }).expect(200);
    expect(await prisma.gamePlayer.findFirst({ where: { nickname: 'Bola' } })).toMatchObject({ score: 0, total_ms: 36_000, served_at: null });
    expect(await prisma.gamePlayer.findFirst({ where: { nickname: 'Ada' } })).toMatchObject({ score: 200, full_marks: 2 });
    expect((await cleo.a.post(`${base}/next`)).body).toMatchObject({ id: 'q2', limit_ms: 36_000 });

    // Pressing it twice by accident changes nothing more.
    await act(host, { action: 'next', to: 2 }).expect(200);
    expect(await prisma.gameAnswer.count()).toBe(4);
    await act(host, { action: 'next', to: 11 }).expect(200);
    expect((await request(server).get(`${base}/board`)).body).toMatchObject({ joined: 3, finished: 3 });
    expect((await bola.a.post(`${base}/next`)).body.id).toBe('q11');
  });

  it('closes, hides a name, resets a player and clears everything', async () => {
    await act(host, { action: 'start' });
    const ada = await joinAs('Ada');
    const bola = await joinAs('Bola');
    await play(ada.a, () => 'textbook');
    await play(bola.a, () => 'classmate');
    await act(host, { action: 'close' });
    expect((await ada.a.post(`${base}/next`)).body.code).toBe('GAME_ENDED');
    expect((await ada.a.get(`${base}/result`).expect(200)).body).toMatchObject({ score: 100, board: null, note: iwaya.encouragement.line });

    const view = (await act(host, { action: 'reveal' })).body;
    const id = view.players.find((p: { nickname: string }) => p.nickname === 'Ada').id;
    expect((await ada.a.get(`${base}/result`)).body.board).toMatchObject({ place: 1, of: 2, claim_code: view.winners[0].claim_code });
    await act(host, { action: 'hide', player: id, hidden: true });
    expect((await request(server).get(`${base}/board`)).body.top[0].nickname).toBe('Name hidden');
    await act(host, { action: 'reset', player: id });
    expect((await ada.a.get(`${base}/me`)).body.player).toBeNull();
    await act(host, { action: 'clear' }).expect(400);
    expect((await act(host, { action: 'clear', confirm: 'CLEAR' }).expect(200)).body).toMatchObject({ status: 'closed', joined: 0 });
    expect(await prisma.gameAnswer.count()).toBe(0);
  });
});
