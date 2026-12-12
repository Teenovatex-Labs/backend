import crypto from 'node:crypto';
import type { Response } from 'express';
import type { AttendanceStatus, Prisma, Role } from '@prisma/client';
import type { AuthRequest } from '../middleware/auth.js';
import { prisma } from '../db.js';
import { HttpError } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { accountAgeDays, screenText } from '../lib/contentFilter.js';
import { ageOn } from '../lib/age.js';
import { uniqueSlug, slugify } from '../lib/slug.js';
import { ensureClassChat } from '../lib/classChat.js';
import { assertNotOutranked } from '../lib/rank.js';

type Actor = { id: string; role: Role; created_at: Date; membership_status: string; email_verified: boolean; suspended_until: Date | null };
type ClassData = {
  title: string;
  description: string;
  level?: string | null;
  capacity?: number;
  status?: 'draft' | 'open' | 'closed';
  starts_on?: string | null;
  ends_on?: string | null;
};
type SessionData = {
  starts_at?: string;
  ends_at?: string;
  meeting_url?: string | null;
  notes?: string | null;
  second_person_id?: string | null;
};
type AttendanceInput = { user_id: string; status: AttendanceStatus }[];

// Decision for owner (@Anasabubakar): grace period after session end before an unconfirmed
// adult-to-minor session is flagged as unconfirmed in the safeguarding review list.
export const PRESENCE_CONFIRMATION_GRACE_MS = 15 * 60 * 1000;

const actorFor = async (userId: string | undefined, requireActiveForAllRoles = false): Promise<Actor> => {
  const actor = userId
    ? await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, role: true, created_at: true, membership_status: true, email_verified: true, suspended_until: true },
      })
    : null;
  if (!actor) throw new HttpError(401, 'UNAUTHORIZED', 'Unauthorized');
  if (actor.suspended_until && actor.suspended_until > new Date()) {
    throw new HttpError(403, 'ACCOUNT_SUSPENDED', 'A suspended account cannot manage classes');
  }
  if ((requireActiveForAllRoles || actor.role === 'tutor') && (actor.membership_status !== 'active' || !actor.email_verified)) {
    throw new HttpError(403, 'MEMBERSHIP_INACTIVE', 'An active, verified account is required');
  }
  return actor;
};

const assertSessionUuid = (sessionId: string): string => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Session ID must be a UUID');
  }
  return sessionId;
};

const screenClassContent = (actor: Actor, values: { title?: string; description?: string }) => {
  for (const text of [values.title, values.description]) {
    if (text === undefined) continue;
    const result = screenText(text, { accountAgeDays: accountAgeDays(actor.created_at) });
    if (!result.ok) throw new HttpError(400, result.code, result.message);
  }
};

const classById = async (id: string) => {
  const row = await prisma.class.findUnique({
    where: { id },
    include: { tutor: { select: { id: true, username: true } } },
  });
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
  return row;
};

const assertCanRead = (actor: Actor, tutorId: string) => {
  if (actor.role === 'tutor' && actor.id !== tutorId) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
};

const assertCanManage = async (actor: Actor, tutorId: string) => {
  if (actor.role === 'tutor' && actor.id !== tutorId) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
  await assertNotOutranked(actor.id, tutorId);
};

const assertNotArchived = (status: string) => {
  if (status === 'archived') throw new HttpError(409, 'CLASS_ARCHIVED', 'Archived classes cannot be changed');
};

const joinCode = () => crypto.randomBytes(32).toString('base64url');

const screenSession = (actor: Actor, body: SessionData) => {
  if (body.notes) {
    const result = screenText(body.notes, { accountAgeDays: accountAgeDays(actor.created_at) });
    if (!result.ok) throw new HttpError(400, result.code, result.message);
  }
};

const isUnder18 = (birthDate: Date | null, at: Date) => !birthDate || ageOn(birthDate, at) < 18;

export const listClasses = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const classes = await prisma.class.findMany({
    where: actor.role === 'tutor' ? { tutor_id: actor.id } : undefined,
    include: { tutor: { select: { id: true, username: true } } },
    orderBy: { created_at: 'desc' },
  });
  res.json({
    items: classes.map((row) => {
      if (actor.role === 'moderator') {
        const { join_code: _joinCode, ...safe } = row;
        return safe;
      }
      return row;
    }),
  });
};

export const getClass = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const row = await classById(String(req.params.id));
  assertCanRead(actor, row.tutor_id);
  if (actor.role === 'moderator') {
    const { join_code: _joinCode, ...safe } = row;
    res.json(safe);
    return;
  }
  res.json(row);
};

export const createClass = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const body = req.body as ClassData;
  screenClassContent(actor, body);
  const baseSlug = slugify(body.title) || 'class';
  const slug = await uniqueSlug(baseSlug, async (candidate) =>
    Boolean(await prisma.class.findUnique({ where: { slug: candidate }, select: { id: true } }))
  );
  const status = body.status ?? 'draft';
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.class.create({
      data: {
        tutor_id: actor.id,
        title: body.title,
        description: body.description,
        slug,
        level: body.level ?? null,
        capacity: body.capacity ?? 30,
        status,
        join_code: status === 'open' ? joinCode() : null,
        starts_on: body.starts_on ? new Date(`${body.starts_on}T00:00:00.000Z`) : null,
        ends_on: body.ends_on ? new Date(`${body.ends_on}T00:00:00.000Z`) : null,
      },
      include: { tutor: { select: { id: true, username: true } } },
    });
    await audit(actor.id, 'class.create', { type: 'class', id: created.id }, undefined, tx);
    if (created.status === 'open') await ensureClassChat(tx, created.id);
    return created;
  });
  res.status(201).json(row);
};

export const updateClass = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const id = String(req.params.id);
  const current = await classById(id);
  await assertCanManage(actor, current.tutor_id);
  const body = req.body as Partial<ClassData>;
  screenClassContent(actor, body);
  const row = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM classes WHERE id = ${id} FOR UPDATE`;
    const latest = await tx.class.findUnique({ where: { id }, select: { starts_on: true, ends_on: true, status: true, join_code: true } });
    if (!latest) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
    assertNotArchived(latest.status);
    const startsOn = body.starts_on === undefined ? latest.starts_on : body.starts_on ? new Date(`${body.starts_on}T00:00:00.000Z`) : null;
    const endsOn = body.ends_on === undefined ? latest.ends_on : body.ends_on ? new Date(`${body.ends_on}T00:00:00.000Z`) : null;
    if (startsOn && endsOn && endsOn < startsOn) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'The end date must not be before the start date');
    }
    if (body.capacity !== undefined) {
      const activeEnrollments = await tx.enrollment.count({ where: { class_id: id, status: 'active' } });
      if (body.capacity < activeEnrollments) throw new HttpError(409, 'CAPACITY_TOO_LOW', 'Capacity cannot be lower than the active enrollment count');
    }
    const status = body.status ?? latest.status;
    const updated = await tx.class.update({
      where: { id },
      data: {
        ...(body.title !== undefined && { title: body.title }),
        ...(body.description !== undefined && { description: body.description }),
        ...(body.level !== undefined && { level: body.level }),
        ...(body.capacity !== undefined && { capacity: body.capacity }),
        ...(body.starts_on !== undefined && { starts_on: startsOn }),
        ...(body.ends_on !== undefined && { ends_on: endsOn }),
        ...(body.status !== undefined && { status }),
        ...(status !== 'open' && { join_code: null }),
        ...(status === 'open' && (latest.status !== 'open' || !latest.join_code) && { join_code: joinCode() }),
      },
      include: { tutor: { select: { id: true, username: true } } },
    });
    await audit(actor.id, 'class.update', { type: 'class', id }, undefined, tx);
    if (updated.status === 'open') await ensureClassChat(tx, id);
    return updated;
  });
  res.json(row);
};

export const archiveClass = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const id = String(req.params.id);
  const current = await classById(id);
  await assertCanManage(actor, current.tutor_id);
  const row = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM classes WHERE id = ${id} FOR UPDATE`;
    const latest = await tx.class.findUnique({ where: { id }, select: { status: true } });
    if (!latest) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
    assertNotArchived(latest.status);
    const archived = await tx.class.update({ where: { id }, data: { status: 'archived', join_code: null } });
    await audit(actor.id, 'class.archive', { type: 'class', id }, undefined, tx);
    return archived;
  });
  res.json({ id: row.id, status: row.status });
};

export const regenerateJoinCode = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const id = String(req.params.id);
  const current = await classById(id);
  await assertCanManage(actor, current.tutor_id);
  const code = joinCode();
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM classes WHERE id = ${id} FOR UPDATE`;
    const latest = await tx.class.findUnique({ where: { id }, select: { status: true } });
    if (!latest) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
    assertNotArchived(latest.status);
    if (latest.status === 'draft') throw new HttpError(409, 'CLASS_NOT_OPEN', 'Open the class before generating a join code');
    await tx.class.update({ where: { id }, data: { join_code: code } });
    await audit(actor.id, 'class.join_code.rotate', { type: 'class', id }, undefined, tx);
  });
  res.json({ id, join_code: code });
};

const classForSessionAccess = async (actor: Actor, id: string, manage: boolean) => {
  const row = await classById(id);
  if (manage) await assertCanManage(actor, row.tutor_id);
  else assertCanRead(actor, row.tutor_id);
  if (manage) assertNotArchived(row.status);
  return row;
};

const isAdultToMinorSession = (
  row: {
    tutor: { birth_date: Date | null };
    enrollments: { user: { birth_date: Date | null } }[];
  },
  sessionStart: Date
): boolean => {
  const adultTutor = !row.tutor.birth_date || !isUnder18(row.tutor.birth_date, sessionStart);
  const hasMinor = row.enrollments.some(({ user }) => isUnder18(user.birth_date, sessionStart));
  return adultTutor && hasMinor;
};

const validateSessionSafeguarding = async (
  tx: Prisma.TransactionClient,
  classId: string,
  sessionStart: Date,
  secondPersonId: string | null | undefined
): Promise<void> => {
  const row = await tx.class.findUnique({
    where: { id: classId },
    select: {
      tutor_id: true,
      tutor: { select: { birth_date: true } },
      enrollments: { where: { status: 'active' }, select: { user: { select: { birth_date: true } } } },
    },
  });
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
  const required = isAdultToMinorSession(row, sessionStart);
  if (required && !secondPersonId) {
    throw new HttpError(400, 'SECOND_PERSON_REQUIRED', 'An eligible second person must be designated for this session');
  }
  if (!secondPersonId) return;

  const second = await tx.user.findUnique({
    where: { id: secondPersonId },
    select: { id: true, role: true, birth_date: true, membership_status: true, email_verified: true, suspended_until: true, safeguarding_cleared_at: true },
  });
  if (
    !second ||
    second.id === row.tutor_id ||
    !['tutor', 'moderator', 'admin'].includes(second.role) ||
    !second.birth_date ||
    isUnder18(second.birth_date, sessionStart) ||
    second.membership_status !== 'active' ||
    !second.email_verified ||
    (second.suspended_until && second.suspended_until > new Date()) ||
    (second.role === 'tutor' && !second.safeguarding_cleared_at)
  ) {
    throw new HttpError(400, 'SECOND_PERSON_INVALID', 'The second person must be a different active, verified adult tutor cleared for safeguarding, moderator, or admin');
  }
};

export const listSessions = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const classId = String(req.params.id);
  await classForSessionAccess(actor, classId, false);
  const items = await prisma.classSession.findMany({ where: { class_id: classId }, orderBy: { starts_at: 'asc' } });
  res.json({ items });
};

export const createSession = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const classId = String(req.params.id);
  const row = await classForSessionAccess(actor, classId, true);
  const body = req.body as SessionData & { starts_at: string; ends_at: string };
  screenSession(actor, body);
  const startsAt = new Date(body.starts_at);
  const endsAt = new Date(body.ends_at);
  if (endsAt <= startsAt) throw new HttpError(400, 'VALIDATION_ERROR', 'The session must end after it starts');
  const session = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM classes WHERE id = ${row.id} FOR UPDATE`;
    const latestClass = await tx.class.findUnique({ where: { id: row.id }, select: { status: true } });
    if (!latestClass) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
    assertNotArchived(latestClass.status);
    await validateSessionSafeguarding(tx, classId, startsAt, body.second_person_id);
    const created = await tx.classSession.create({
      data: {
        class_id: row.id,
        starts_at: startsAt,
        ends_at: endsAt,
        meeting_url: body.meeting_url ?? null,
        notes: body.notes ?? null,
        second_person_id: body.second_person_id ?? null,
      },
    });
    await audit(actor.id, 'class.session.create', { type: 'class_session', id: created.id }, undefined, tx);
    return created;
  });
  res.status(201).json(session);
};

export const updateSession = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const classId = String(req.params.id);
  await classForSessionAccess(actor, classId, true);
  const sessionId = String(req.params.sessionId);
  const body = req.body as SessionData;
  screenSession(actor, body);
  const updated = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM classes WHERE id = ${classId} FOR UPDATE`;
    const latestClass = await tx.class.findUnique({ where: { id: classId }, select: { status: true } });
    if (!latestClass) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
    assertNotArchived(latestClass.status);
    await tx.$queryRaw`SELECT id FROM class_sessions WHERE id = ${sessionId} AND class_id = ${classId} FOR UPDATE`;
    const current = await tx.classSession.findFirst({ where: { id: sessionId, class_id: classId } });
    if (!current) throw new HttpError(404, 'NOT_FOUND', 'Session not found');
    const startsAt = body.starts_at ? new Date(body.starts_at) : current.starts_at;
    const endsAt = body.ends_at ? new Date(body.ends_at) : current.ends_at;
    if (endsAt <= startsAt) throw new HttpError(400, 'VALIDATION_ERROR', 'The session must end after it starts');
    const secondPersonId = body.second_person_id === undefined ? current.second_person_id : body.second_person_id;
    if (
      current.second_person_confirmed_at &&
      (secondPersonId !== current.second_person_id ||
        startsAt.getTime() !== current.starts_at.getTime() ||
        endsAt.getTime() !== current.ends_at.getTime())
    ) {
      throw new HttpError(
        409,
        'PRESENCE_ALREADY_CONFIRMED',
        'A session with confirmed second-person presence cannot change its schedule or designated second person'
      );
    }
    await validateSessionSafeguarding(tx, classId, startsAt, secondPersonId);
    const saved = await tx.classSession.update({
      where: { id: sessionId },
      data: {
        ...(body.starts_at !== undefined && { starts_at: startsAt }),
        ...(body.ends_at !== undefined && { ends_at: endsAt }),
        ...(body.meeting_url !== undefined && { meeting_url: body.meeting_url }),
        ...(body.notes !== undefined && { notes: body.notes }),
        ...(body.second_person_id !== undefined && { second_person_id: body.second_person_id }),
      },
    });
    await audit(actor.id, 'class.session.update', { type: 'class_session', id: saved.id }, undefined, tx);
    return saved;
  });
  res.json(updated);
};

export const deleteSession = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const classId = String(req.params.id);
  await classForSessionAccess(actor, classId, true);
  const sessionId = String(req.params.sessionId);
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM classes WHERE id = ${classId} FOR UPDATE`;
    const latestClass = await tx.class.findUnique({ where: { id: classId }, select: { status: true } });
    if (!latestClass) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
    assertNotArchived(latestClass.status);
    const locked = await tx.$queryRaw<{ id: string; second_person_confirmed_at: Date | null }[]>`
      SELECT id, second_person_confirmed_at FROM class_sessions WHERE id = ${sessionId} AND class_id = ${classId} FOR UPDATE
    `;
    if (locked.length === 0) return 'missing' as const;
    if (locked[0]!.second_person_confirmed_at) return 'has_presence_confirmation' as const;
    if (await tx.attendance.count({ where: { session_id: sessionId } })) return 'has_attendance' as const;
    await tx.classSession.delete({ where: { id: sessionId } });
    await audit(actor.id, 'class.session.delete', { type: 'class_session', id: sessionId }, undefined, tx);
    return 'deleted' as const;
  });
  if (result === 'missing') throw new HttpError(404, 'NOT_FOUND', 'Session not found');
  if (result === 'has_presence_confirmation') {
    throw new HttpError(409, 'PRESENCE_ALREADY_CONFIRMED', 'A session with confirmed second-person presence cannot be deleted');
  }
  if (result === 'has_attendance') throw new HttpError(409, 'SESSION_HAS_ATTENDANCE', 'A session with attendance cannot be deleted');
  res.json({ id: sessionId, deleted: true });
};

const requireTutorClass = async (actor: Actor, classId: string, tx: Prisma.TransactionClient | typeof prisma = prisma) => {
  if (actor.role !== 'tutor') throw new HttpError(403, 'FORBIDDEN', 'Only the class tutor can access attendance');
  const row = await tx.class.findUnique({ where: { id: classId }, select: { id: true, tutor_id: true, status: true } });
  if (!row || row.tutor_id !== actor.id) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
  return row;
};

const attendanceCounts = (statuses: (AttendanceStatus | null)[]) => ({
  present: statuses.filter((status) => status === 'present').length,
  absent: statuses.filter((status) => status === 'absent').length,
  excused: statuses.filter((status) => status === 'excused').length,
  unmarked: statuses.filter((status) => status === null).length,
});

export const markAttendance = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const sessionId = assertSessionUuid(String(req.params.id));
  const { attendance } = req.body as { attendance: AttendanceInput };
  const result = await prisma.$transaction(async (tx) => {
    const initial = await tx.classSession.findUnique({ where: { id: sessionId }, select: { id: true, class_id: true } });
    if (!initial) throw new HttpError(404, 'NOT_FOUND', 'Session not found');
    await tx.$queryRaw`SELECT id FROM classes WHERE id = ${initial.class_id} FOR UPDATE`;
    const session = await tx.classSession.findUnique({ where: { id: sessionId }, select: { id: true, class_id: true } });
    if (!session) throw new HttpError(404, 'NOT_FOUND', 'Session not found');
    const classRow = await requireTutorClass(actor, session.class_id, tx);
    if (classRow.status === 'archived') throw new HttpError(409, 'CLASS_ARCHIVED', 'Archived classes cannot be changed');

    for (const item of attendance) {
      const enrollment = await tx.enrollment.findUnique({
        where: { class_id_user_id: { class_id: session.class_id, user_id: item.user_id } },
        select: { status: true },
      });
      if (enrollment?.status !== 'active') {
        throw new HttpError(400, 'MEMBER_NOT_ENROLLED', 'Attendance can only be marked for active class members');
      }
    }

    await Promise.all(attendance.map((item) =>
      tx.attendance.upsert({
        where: { session_id_user_id: { session_id: session.id, user_id: item.user_id } },
        create: { session_id: session.id, user_id: item.user_id, status: item.status, marked_by: actor.id },
        update: { status: item.status, marked_by: actor.id, marked_at: new Date() },
      })
    ));
    await audit(actor.id, 'attendance.mark', { type: 'class_session', id: session.id }, { count: attendance.length }, tx);
    return { sessionId: session.id, updated: attendance.length };
  });
  res.json(result);
};

export const classAttendanceMatrix = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const classId = String(req.params.id);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(classId)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Class ID must be a UUID');
  }
  await requireTutorClass(actor, classId);
  const [sessions, enrollments, records] = await prisma.$transaction([
    prisma.classSession.findMany({
      where: { class_id: classId },
      orderBy: { starts_at: 'asc' },
      select: { id: true, starts_at: true, ends_at: true },
    }),
    prisma.enrollment.findMany({
      where: { class_id: classId, status: 'active' },
      orderBy: { joined_at: 'asc' },
      select: { user: { select: { id: true, username: true, avatar_url: true } } },
    }),
    prisma.attendance.findMany({
      where: { session: { class_id: classId } },
      select: { session_id: true, user_id: true, status: true, marked_at: true },
    }),
  ]);
  const byStudentSession = new Map(records.map((record) => [`${record.user_id}:${record.session_id}`, record]));
  res.json({
    sessions,
    items: enrollments.map(({ user }) => {
      const attendance = sessions.map((session) => {
        const record = byStudentSession.get(`${user.id}:${session.id}`);
        return { session_id: session.id, status: record?.status ?? null, marked_at: record?.marked_at ?? null };
      });
      return { user, attendance, summary: attendanceCounts(attendance.map(({ status }) => status)) };
    }),
  });
};

export const myAttendance = async (req: AuthRequest, res: Response): Promise<void> => {
  const classId = String(req.params.id);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(classId)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Class ID must be a UUID');
  }
  const enrollment = await prisma.enrollment.findFirst({
    where: { class_id: classId, user_id: req.userId!, status: 'active' },
    select: { class_id: true },
  });
  if (!enrollment) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
  const [sessions, records] = await prisma.$transaction([
    prisma.classSession.findMany({
      where: { class_id: classId },
      orderBy: { starts_at: 'asc' },
      select: { id: true, starts_at: true, ends_at: true },
    }),
    prisma.attendance.findMany({
      where: { user_id: req.userId!, session: { class_id: classId } },
      select: { session_id: true, status: true, marked_at: true },
    }),
  ]);
  const bySession = new Map(records.map((record) => [record.session_id, record]));
  const attendance = sessions.map((session) => {
    const record = bySession.get(session.id);
    return {
      session_id: session.id,
      starts_at: session.starts_at,
      ends_at: session.ends_at,
      status: record?.status ?? null,
      marked_at: record?.marked_at ?? null,
    };
  });
  res.json({ class_id: enrollment.class_id, attendance, summary: attendanceCounts(attendance.map(({ status }) => status)) });
};

export const classProgress = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  if (!['tutor', 'admin'].includes(actor.role)) throw new HttpError(403, 'FORBIDDEN', 'Tutor or admin access is required');
  const classId = String(req.params.id);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(classId)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Class ID must be a UUID');
  }
  const classRow = await classForSessionAccess(actor, classId, false);
  const [sessions, enrollments, records] = await prisma.$transaction([
    prisma.classSession.findMany({
      where: { class_id: classId },
      select: { id: true },
    }),
    prisma.enrollment.findMany({
      where: { class_id: classId, status: 'active' },
      orderBy: { joined_at: 'asc' },
      select: { user: { select: { id: true, username: true, avatar_url: true } } },
    }),
    prisma.attendance.findMany({
      where: { session: { class_id: classId } },
      select: { session_id: true, user_id: true, status: true },
    }),
  ]);
  const byStudentSession = new Map(records.map((record) => [`${record.user_id}:${record.session_id}`, record.status]));
  const items = enrollments.map(({ user }) => {
    const statuses = sessions.map((session) => byStudentSession.get(`${user.id}:${session.id}`) ?? null);
    const present = statuses.filter((status) => status === 'present').length;
    const absent = statuses.filter((status) => status === 'absent').length;
    const excused = statuses.filter((status) => status === 'excused').length;
    const unmarked = statuses.filter((status) => status === null).length;
    const counted = present + absent;
    return {
      user,
      attendance: {
        present,
        absent,
        excused,
        unmarked,
        rate: counted ? Math.round((present / counted) * 1000) / 10 : null,
      },
      learn_progress: { linked_tracks: [], completed_lessons: 0, track_linkage_available: false },
    };
  });
  await audit(actor.id, 'class.progress.view', { type: 'class', id: classRow.id });
  res.json({ class_id: classRow.id, sessions_count: sessions.length, items });
};

/**
 * Records one-time presence confirmation by the designated second person on an adult-to-minor session.
 * Decision for owner (@Anasabubakar): confirmation opens at `starts_at` with no closing cutoff so late
 * confirmations are still captured with their exact timestamp (`late: true` in audit metadata).
 */
export const confirmSecondPersonPresence = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId, true);
  const sessionId = assertSessionUuid(String(req.params.id));

  const updated = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM class_sessions WHERE id = ${sessionId} FOR UPDATE`;
    if (locked.length === 0) throw new HttpError(404, 'NOT_FOUND', 'Session not found');

    const session = await tx.classSession.findUnique({
      where: { id: sessionId },
      include: {
        class: {
          select: {
            id: true,
            status: true,
            tutor_id: true,
            tutor: { select: { birth_date: true } },
            enrollments: { where: { status: 'active' }, select: { user: { select: { birth_date: true } } } },
          },
        },
      },
    });
    if (!session) throw new HttpError(404, 'NOT_FOUND', 'Session not found');
    assertNotArchived(session.class.status);

    if (!isAdultToMinorSession(session.class, session.starts_at)) {
      throw new HttpError(409, 'PRESENCE_NOT_REQUIRED', 'Presence confirmation is only required for adult-tutor sessions with students under 18');
    }
    if (!session.second_person_id || session.second_person_id !== actor.id) {
      throw new HttpError(403, 'NOT_DESIGNATED_SECOND_PERSON', 'Only the designated second person may confirm their presence');
    }
    if (session.second_person_confirmed_at !== null) {
      throw new HttpError(409, 'ALREADY_CONFIRMED', 'Second-person presence has already been confirmed for this session');
    }

    const now = new Date();
    if (now.getTime() < session.starts_at.getTime()) {
      throw new HttpError(409, 'SESSION_NOT_STARTED', 'Presence cannot be confirmed before the session starts');
    }

    const { count } = await tx.classSession.updateMany({
      where: { id: sessionId, second_person_id: actor.id, second_person_confirmed_at: null },
      data: { second_person_confirmed_at: now, second_person_confirmed_by: actor.id },
    });
    if (count !== 1) {
      throw new HttpError(409, 'ALREADY_CONFIRMED', 'Second-person presence has already been confirmed for this session');
    }

    await audit(
      actor.id,
      'class_session.presence_confirmed',
      { type: 'class_session', id: sessionId },
      {
        class_id: session.class_id,
        second_person_id: actor.id,
        confirmed_at: now.toISOString(),
        late: now.getTime() > session.ends_at.getTime() + PRESENCE_CONFIRMATION_GRACE_MS,
      },
      tx
    );

    return tx.classSession.findUniqueOrThrow({ where: { id: sessionId } });
  });

  res.json(updated);
};

/**
 * Safeguarding review list of overdue adult-to-minor sessions missing second-person confirmation.
 * Decisions for owner (@Anasabubakar):
 * - Grace period is 15 minutes after `ends_at`.
 * - Guarded by `reports.read` (moderators and admins) rather than admin-only `access.manage`.
 * - Flags overdue sessions lazily when reviewed (no background scheduler or notifications) and does
 *   not automatically block classes or payouts.
 */
export const listUnconfirmedPresenceSessions = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId, true);
  const now = new Date();
  const cutoff = new Date(now.getTime() - PRESENCE_CONFIRMATION_GRACE_MS);

  const candidates = await prisma.classSession.findMany({
    where: { second_person_confirmed_at: null, ends_at: { lte: cutoff } },
    orderBy: { ends_at: 'asc' },
    include: {
      class: {
        select: {
          id: true,
          title: true,
          tutor_id: true,
          tutor: { select: { birth_date: true } },
          enrollments: { where: { status: 'active' }, select: { user: { select: { birth_date: true } } } },
        },
      },
    },
  });

  const unconfirmed = candidates.filter((session) => isAdultToMinorSession(session.class, session.starts_at));
  const toFlag = unconfirmed.filter((session) => session.presence_flagged_at === null);

  if (toFlag.length > 0) {
    await prisma.$transaction(async (tx) => {
      for (const session of toFlag) {
        const { count } = await tx.classSession.updateMany({
          where: { id: session.id, presence_flagged_at: null, second_person_confirmed_at: null },
          data: { presence_flagged_at: now },
        });
        if (count === 1) {
          session.presence_flagged_at = now;
          await audit(
            actor.id,
            'class_session.presence_missing_flagged',
            { type: 'class_session', id: session.id },
            {
              class_id: session.class_id,
              second_person_id: session.second_person_id,
              ends_at: session.ends_at.toISOString(),
              flagged_at: now.toISOString(),
            },
            tx
          );
        }
      }
    });
  }

  res.json({
    grace_period_minutes: PRESENCE_CONFIRMATION_GRACE_MS / 60_000,
    items: unconfirmed.map((session) => ({
      session_id: session.id,
      class_id: session.class_id,
      class_title: session.class.title,
      tutor_id: session.class.tutor_id,
      second_person_id: session.second_person_id,
      starts_at: session.starts_at.toISOString(),
      ends_at: session.ends_at.toISOString(),
      presence_flagged_at: session.presence_flagged_at?.toISOString() ?? null,
      status: 'unconfirmed' as const,
    })),
  });
};
