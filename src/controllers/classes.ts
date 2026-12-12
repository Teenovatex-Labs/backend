import type { Response } from 'express';
import type { EnrollmentStatus, Prisma, Role } from '@prisma/client';
import type { AuthRequest } from '../middleware/auth.js';
import { prisma } from '../db.js';
import { HttpError } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { createNotification } from '../lib/notify.js';
import { ageOn, MIN_AGE } from '../lib/age.js';
import { syncClassChatMember } from '../lib/classChat.js';
import { assertNotOutranked } from '../lib/rank.js';

type Actor = { id: string; role: Role; membership_status: string; email_verified: boolean; suspended_until: Date | null };
type ClassRecord = { id: string; tutor_id: string; capacity: number; status: string; join_code: string | null };

const activeStatuses: EnrollmentStatus[] = ['pending', 'active'];

const getActor = async (userId: string | undefined): Promise<Actor> => {
  const actor = userId
    ? await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, role: true, membership_status: true, email_verified: true, suspended_until: true },
      })
    : null;
  if (!actor) throw new HttpError(401, 'UNAUTHORIZED', 'Unauthorized');
  if (actor.suspended_until && actor.suspended_until > new Date()) {
    throw new HttpError(403, 'ACCOUNT_SUSPENDED', 'A suspended account cannot access class enrollments');
  }
  if (actor.role === 'tutor' && (actor.membership_status !== 'active' || !actor.email_verified)) {
    throw new HttpError(403, 'MEMBERSHIP_INACTIVE', 'An active, verified tutor account is required');
  }
  return actor;
};

const classForStaff = async (
  id: string,
  actor: Actor,
  tx: Prisma.TransactionClient | typeof prisma = prisma
): Promise<ClassRecord> => {
  const row = await tx.class.findUnique({
    where: { id },
    select: { id: true, tutor_id: true, capacity: true, status: true, join_code: true },
  });
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
  if (actor.role === 'tutor' && actor.id !== row.tutor_id) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
  if (row.status === 'archived') throw new HttpError(409, 'CLASS_ARCHIVED', 'Archived classes cannot be changed');
  return row;
};

const lockClass = async (tx: Prisma.TransactionClient, id: string) => {
  await tx.$queryRaw`SELECT id FROM classes WHERE id = ${id} FOR UPDATE`;
};

const uuidParam = (value: string, name: string) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${name} must be a UUID`);
  }
  return value;
};

const requireMemberAge = async (userId: string) => {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { birth_date: true } });
  if (!user?.birth_date || ageOn(user.birth_date) < MIN_AGE) {
    throw new HttpError(403, 'UNDER_AGE', `TeenovateX is for ages ${MIN_AGE} and up`);
  }
};

export const joinClass = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = req.userId!;
  await requireMemberAge(userId);
  const { join_code } = req.body as { join_code: string };
  const matched = await prisma.class.findUnique({ where: { join_code }, select: { id: true } });
  if (!matched) throw new HttpError(404, 'CLASS_NOT_FOUND', 'No open class matches that join code');

  const result = await prisma.$transaction(async (tx) => {
    await lockClass(tx, matched.id);
    const row = await tx.class.findUnique({
      where: { id: matched.id },
      select: { id: true, capacity: true, status: true, join_code: true },
    });
    if (!row || row.status !== 'open' || row.join_code !== join_code) {
      throw new HttpError(404, 'CLASS_NOT_FOUND', 'No open class matches that join code');
    }

    const existing = await tx.enrollment.findUnique({
      where: { class_id_user_id: { class_id: row.id, user_id: userId } },
    });
    if (existing && existing.status !== 'removed') {
      return { enrollment: existing, created: false };
    }
    const occupied = await tx.enrollment.count({ where: { class_id: row.id, status: { in: activeStatuses } } });
    if (occupied >= row.capacity) throw new HttpError(409, 'CLASS_FULL', 'This class has reached capacity');

    const enrollment = existing
      ? await tx.enrollment.update({
          where: { id: existing.id },
          data: { status: 'pending', joined_at: new Date() },
        })
      : await tx.enrollment.create({ data: { class_id: row.id, user_id: userId, status: 'pending' } });
    await audit(userId, 'class.enrollment.request', { type: 'enrollment', id: enrollment.id }, undefined, tx);
    return { enrollment, created: true };
  });
  res.status(result.created ? 201 : 200).json({ id: result.enrollment.id, status: result.enrollment.status });
};

const memberClassSelect = {
  id: true,
  title: true,
  description: true,
  level: true,
  starts_on: true,
  ends_on: true,
  status: true,
} as const;

export const listMyClasses = async (req: AuthRequest, res: Response): Promise<void> => {
  const items = await prisma.enrollment.findMany({
    where: { user_id: req.userId!, status: { in: activeStatuses } },
    orderBy: { joined_at: 'desc' },
    select: { id: true, status: true, joined_at: true, class: { select: memberClassSelect } },
  });
  res.json({ items });
};

export const getMyClass = async (req: AuthRequest, res: Response): Promise<void> => {
  const classId = uuidParam(String(req.params.id), 'Class ID');
  const enrollment = await prisma.enrollment.findFirst({
    where: {
      user_id: req.userId!,
      class_id: classId,
      status: { in: activeStatuses },
    },
    select: { id: true, status: true, joined_at: true, class: { select: memberClassSelect } },
  });
  if (!enrollment) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
  res.json(enrollment);
};

export const listRoster = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = await getActor(req.userId);
  const classId = uuidParam(String(req.params.id), 'Class ID');
  const row = await classForStaff(classId, actor);
  const items = await prisma.enrollment.findMany({
    where: { class_id: row.id, status: { in: activeStatuses } },
    orderBy: { joined_at: 'asc' },
    select: {
      id: true,
      status: true,
      joined_at: true,
      user: { select: { id: true, username: true, avatar_url: true } },
    },
  });
  res.json({ items });
};

const updateEnrollment = async (
  req: AuthRequest,
  nextStatus: 'active' | 'removed'
): Promise<{ enrollmentId: string; userId: string; classId: string }> => {
  const actor = await getActor(req.userId);
  const classId = uuidParam(String(req.params.id), 'Class ID');
  const userId = uuidParam(String(req.params.userId), 'User ID');
  return prisma.$transaction(async (tx) => {
    await lockClass(tx, classId);
    const row = await classForStaff(classId, actor, tx);
    await assertNotOutranked(actor.id, row.tutor_id);
    const enrollment = await tx.enrollment.findUnique({
      where: { class_id_user_id: { class_id: row.id, user_id: userId } },
      select: { id: true, user_id: true, status: true },
    });
    if (!enrollment || enrollment.status === 'removed') throw new HttpError(404, 'ENROLLMENT_NOT_FOUND', 'Enrollment not found');
    if (nextStatus === 'active') {
      if (enrollment.status === 'active') throw new HttpError(409, 'ALREADY_APPROVED', 'This enrollment is already active');
      const member = await tx.user.findUnique({
        where: { id: userId },
        select: { birth_date: true, membership_status: true, suspended_until: true },
      });
      if (
        !member?.birth_date ||
        ageOn(member.birth_date) < MIN_AGE ||
        member.membership_status !== 'active' ||
        (member.suspended_until && member.suspended_until > new Date())
      ) {
        throw new HttpError(409, 'MEMBER_NOT_ELIGIBLE', 'This member is no longer eligible to join the class');
      }
      const occupied = await tx.enrollment.count({ where: { class_id: row.id, status: { in: activeStatuses } } });
      if (occupied > row.capacity) throw new HttpError(409, 'CLASS_FULL', 'This class has reached capacity');
    }
    await tx.enrollment.update({ where: { id: enrollment.id }, data: { status: nextStatus } });
    await syncClassChatMember(tx, row.id, userId, nextStatus === 'active');
    await audit(actor.id, `class.enrollment.${nextStatus === 'active' ? 'approve' : 'remove'}`, { type: 'enrollment', id: enrollment.id }, undefined, tx);
    return { enrollmentId: enrollment.id, userId: enrollment.user_id, classId: row.id };
  });
};

export const approveEnrollment = async (req: AuthRequest, res: Response): Promise<void> => {
  const result = await updateEnrollment(req, 'active');
  await createNotification(result.userId, 'class_enrollment', 'Your request to join the class was approved.', {
    link: `/classes/${result.classId}`,
  });
  res.json({ id: result.enrollmentId, status: 'active' });
};

export const removeEnrollment = async (req: AuthRequest, res: Response): Promise<void> => {
  const result = await updateEnrollment(req, 'removed');
  await createNotification(result.userId, 'class_enrollment', 'You have been removed from the class.', {
    link: '/classes/mine',
  });
  res.json({ id: result.enrollmentId, status: 'removed' });
};
