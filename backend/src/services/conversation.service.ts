import { type Prisma, type PrismaClient } from "@prisma/client";
import { AppError } from "../lib/errors.js";

export async function createConversation(
  prisma: PrismaClient,
  userId: string,
  title?: string,
) {
  return prisma.conversation.create({
    data: {
      userId,
      title: title?.trim().slice(0, 120) || "New Order Chat",
    },
  });
}

export async function listConversations(prisma: PrismaClient, userId: string) {
  const conversations = await prisma.conversation.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    include: {
      _count: { select: { messages: true } },
    },
  });
  return {
    conversations: conversations.map((c) => ({
      id: c.id,
      title: c.title,
      messageCount: c._count.messages,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    })),
    total: conversations.length,
  };
}

export async function getConversationWithMessages(
  prisma: PrismaClient,
  userId: string,
  conversationId: string,
  messageLimit = 50,
) {
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, userId },
    include: {
      messages: {
        orderBy: { createdAt: "asc" },
        take: messageLimit,
      },
    },
  });
  if (!conversation) {
    throw new AppError(
      404,
      "CONVERSATION_NOT_FOUND",
      "Conversation not found.",
    );
  }
  return conversation;
}

export async function deleteConversation(
  prisma: PrismaClient,
  userId: string,
  conversationId: string,
) {
  const existing = await prisma.conversation.findFirst({
    where: { id: conversationId, userId },
    select: { id: true },
  });
  if (!existing) {
    throw new AppError(
      404,
      "CONVERSATION_NOT_FOUND",
      "Conversation not found.",
    );
  }
  await prisma.conversation.delete({ where: { id: existing.id } });
  return { deleted: true, conversationId: existing.id };
}

export async function appendMessage(
  prisma: PrismaClient,
  input: {
    conversationId: string;
    role: "user" | "assistant" | "tool";
    content: string;
    toolCalls?: Prisma.InputJsonValue;
    toolResults?: Prisma.InputJsonValue;
  },
) {
  const [message] = await prisma.$transaction([
    prisma.message.create({
      data: {
        conversationId: input.conversationId,
        role: input.role,
        content: input.content,
        ...(input.toolCalls !== undefined ? { toolCalls: input.toolCalls } : {}),
        ...(input.toolResults !== undefined
          ? { toolResults: input.toolResults }
          : {}),
      },
    }),
    prisma.conversation.update({
      where: { id: input.conversationId },
      data: { updatedAt: new Date() },
    }),
  ]);
  return message;
}
