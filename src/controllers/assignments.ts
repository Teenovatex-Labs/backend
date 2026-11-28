import type { Response } from 'express';
import type { Prisma, Role } from '@prisma/client';
import type { AuthRequest } from '../middleware/auth.js';
import { prisma } from '../db.js';
import { HttpError } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { accountAgeDays, screenText } from '../lib/contentFilter.js';
import { ageOn, MIN_AGE } from '../lib/age.js';

type Actor = {
  id: string;
  role: Role;
  created_at: Date;
  membership_status: string;
  email_verified: boolean;
  suspended_until: Date | null;
};
type ResourceInput = { label: string; url: string };
type AssignmentInput = {
  title?: string;
  instructions?: string;
  due_at?: string | null;
  max_points?: number;
  status?: 'draft' | 'published' | 'closed';
  resources?: ResourceInput[];
};

const actorFor = async (userId: string | undefined): Promise<Actor> => {
  const actor = userId
    ? await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, role: true, created_at: true, membership_status: true, email_verified: true, suspended_until: true },
      })
    : null;
  if (!actor) throw new HttpError(401, 'UNAUTHORIZED', 'Unauthorized');
  if (actor.suspended_until && actor.suspended_until > new Date()) {
    throw new HttpError(403, 'ACCOUNT_SUSPENDED', 'A suspended account cannot manage assignments');
  }
  if (actor.role === 'tutor' && (actor.membership_status !== 'active' || !actor.email_verified)) {
    throw new HttpError(403, 'MEMBERSHIP_INACTIVE', 'An active, verified tutor account is required');
  }
  return actor;
};

const uuidParam = (value: string, label: string) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${label} must be a UUID`);
  }
  return value;
};

const classForTutor = async (
  tx: Prisma.TransactionClient | typeof prisma,
  classId: string,
  actor: Actor
) => {
  const row = await tx.class.findUnique({
    where: { id: classId },
    select: { id: true, tutor_id: true, status: true },
  });
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
  if (actor.role === 'tutor' && row.tutor_id !== actor.id) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
  if (!['tutor', 'admin'].includes(actor.role)) throw new HttpError(403, 'FORBIDDEN', 'Tutor or admin access is required');
  if (row.status === 'archived') throw new HttpError(409, 'CLASS_ARCHIVED', 'Archived classes cannot be changed');
  return row;
};

const screenAssignment = (actor: Actor, body: AssignmentInput) => {
  for (const text of [body.title, body.instructions, ...(body.resources ?? []).map(({ label }) => label)]) {
    if (text === undefined) continue;
    const result = screenText(text, { accountAgeDays: accountAgeDays(actor.created_at) });
    if (!result.ok) throw new HttpError(400, result.code, result.message);
  }
};

export const listTutorAssignments = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const classId = uuidParam(String(req.params.id), 'Class ID');
  const row = await classForTutor(prisma, classId, actor);
  const items = await prisma.assignment.findMany({
    where: { class_id: row.id },
    orderBy: [{ due_at: 'asc' }, { created_at: 'desc' }],
    include: { resources: { orderBy: { label: 'asc' } } },
  });
  res.json({ items });
};

export const createAssignment = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const classId = uuidParam(String(req.params.id), 'Class ID');
  const body = req.body as AssignmentInput & { title: string; instructions: string; max_points: number };
  screenAssignment(actor, body);
  const row = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM classes WHERE id = ${classId} FOR UPDATE`;
    const classRow = await classForTutor(tx, classId, actor);
    if (body.status === 'published' && classRow.status !== 'open') {
      throw new HttpError(409, 'CLASS_NOT_OPEN', 'Open the class before publishing assignments');
    }
    const created = await tx.assignment.create({
      data: {
        class_id: classId,
        title: body.title,
        instructions: body.instructions,
        due_at: body.due_at ? new Date(body.due_at) : null,
        max_points: body.max_points,
        status: body.status ?? 'draft',
        ...(body.resources && { resources: { create: body.resources } }),
      },
      include: { resources: { orderBy: { label: 'asc' } } },
    });
    await audit(actor.id, 'assignment.create', { type: 'assignment', id: created.id }, { class_id: classId }, tx);
    return created;
  });
  res.status(201).json(row);
};

export const updateAssignment = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const classId = uuidParam(String(req.params.id), 'Class ID');
  const assignmentId = uuidParam(String(req.params.assignmentId), 'Assignment ID');
  const body = req.body as AssignmentInput;
  screenAssignment(actor, body);
  const row = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM classes WHERE id = ${classId} FOR UPDATE`;
    const classRow = await classForTutor(tx, classId, actor);
    const current = await tx.assignment.findFirst({
      where: { id: assignmentId, class_id: classId },
      select: { id: true, status: true },
    });
    if (!current) throw new HttpError(404, 'ASSIGNMENT_NOT_FOUND', 'Assignment not found');
    if (current.status === 'closed') throw new HttpError(409, 'ASSIGNMENT_CLOSED', 'Closed assignments cannot be changed');
    if (body.status === 'published' && classRow.status !== 'open') {
      throw new HttpError(409, 'CLASS_NOT_OPEN', 'Open the class before publishing assignments');
    }
    const updated = await tx.assignment.update({
      where: { id: assignmentId },
      data: {
        ...(body.title !== undefined && { title: body.title }),
        ...(body.instructions !== undefined && { instructions: body.instructions }),
        ...(body.due_at !== undefined && { due_at: body.due_at ? new Date(body.due_at) : null }),
        ...(body.max_points !== undefined && { max_points: body.max_points }),
        ...(body.status !== undefined && { status: body.status }),
        ...(body.resources !== undefined && {
          resources: { deleteMany: {}, create: body.resources },
        }),
      },
      include: { resources: { orderBy: { label: 'asc' } } },
    });
    await audit(actor.id, 'assignment.update', { type: 'assignment', id: assignmentId }, { class_id: classId }, tx);
    return updated;
  });
  res.json(row);
};

export const closeAssignment = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await actorFor(req.userId);
  const classId = uuidParam(String(req.params.id), 'Class ID');
  const assignmentId = uuidParam(String(req.params.assignmentId), 'Assignment ID');
  const row = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM classes WHERE id = ${classId} FOR UPDATE`;
    await classForTutor(tx, classId, actor);
    const current = await tx.assignment.findFirst({
      where: { id: assignmentId, class_id: classId },
      select: { id: true, status: true },
    });
    if (!current) throw new HttpError(404, 'ASSIGNMENT_NOT_FOUND', 'Assignment not found');
    if (current.status === 'closed') throw new HttpError(409, 'ASSIGNMENT_CLOSED', 'Assignment is already closed');
    const closed = await tx.assignment.update({
      where: { id: assignmentId },
      data: { status: 'closed' },
      include: { resources: { orderBy: { label: 'asc' } } },
    });
    await audit(actor.id, 'assignment.close', { type: 'assignment', id: assignmentId }, { class_id: classId }, tx);
    return closed;
  });
  res.json(row);
};

export const listStudentAssignments = async (req: AuthRequest, res: Response): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: { birth_date: true, membership_status: true, suspended_until: true },
  });
  if (
    !user?.birth_date ||
    ageOn(user.birth_date) < MIN_AGE ||
    user.membership_status !== 'active' ||
    (user.suspended_until && user.suspended_until > new Date())
  ) {
    throw new HttpError(403, 'MEMBER_NOT_ELIGIBLE', 'An active, unsuspended member aged 13 or older is required');
  }
  const classId = uuidParam(String(req.params.id), 'Class ID');
  const enrollment = await prisma.enrollment.findFirst({
    where: { class_id: classId, user_id: req.userId!, status: 'active' },
    select: { id: true },
  });
  if (!enrollment) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
  const items = await prisma.assignment.findMany({
    where: { class_id: classId, status: 'published' },
    orderBy: [{ due_at: 'asc' }, { created_at: 'desc' }],
    select: {
      id: true,
      title: true,
      instructions: true,
      due_at: true,
      max_points: true,
      status: true,
      resources: { orderBy: { label: 'asc' }, select: { id: true, label: true, url: true } },
    },
  });
  res.json({ items });
};
