import type { Prisma } from '@prisma/client';
import { HttpError } from './errors.js';

export const ensureClassChat = async (tx: Prisma.TransactionClient, classId: string): Promise<string> => {
  const classRow = await tx.class.findUnique({
    where: { id: classId },
    select: { tutor_id: true, enrollments: { where: { status: 'active' }, select: { user_id: true } } },
  });
  if (!classRow) throw new HttpError(404, 'NOT_FOUND', 'Class not found');
  const userIds = [...new Set([classRow.tutor_id, ...classRow.enrollments.map(({ user_id }) => user_id)])];
  const conversation = await tx.conversation.upsert({
    where: { class_id: classId },
    create: { class_id: classId, members: { create: userIds.map((user_id) => ({ user_id })) } },
    update: {},
    select: { id: true },
  });
  await tx.conversationMember.createMany({
    data: userIds.map((user_id) => ({ conversation_id: conversation.id, user_id })),
    skipDuplicates: true,
  });
  return conversation.id;
};

export const syncClassChatMember = async (
  tx: Prisma.TransactionClient,
  classId: string,
  userId: string,
  present: boolean
): Promise<void> => {
  const conversation = await tx.conversation.findUnique({ where: { class_id: classId }, select: { id: true } });
  if (present) {
    const classRow = await tx.class.findUnique({ where: { id: classId }, select: { status: true } });
    if (!conversation && classRow?.status === 'open') {
      await ensureClassChat(tx, classId);
      return;
    }
    if (conversation) {
      await tx.conversationMember.createMany({
        data: [{ conversation_id: conversation.id, user_id: userId }],
        skipDuplicates: true,
      });
    }
    return;
  }
  if (conversation) {
    await tx.conversationMember.deleteMany({ where: { conversation_id: conversation.id, user_id: userId } });
  }
};
