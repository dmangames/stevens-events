import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

type Db = Prisma.TransactionClient | typeof prisma;

/** Orders that currently occupy seats: PAID, or PENDING with an unexpired hold. */
export function activeOrderWhere(): Prisma.OrderWhereInput {
  return { OR: [{ status: "PAID" }, { status: "PENDING", holdExpiresAt: { gt: new Date() } }] };
}

/**
 * Seats taken = tickets in PAID orders + tickets in PENDING orders whose hold hasn't expired
 * + the host's own group (Session.hostCount).
 * Checkout re-checks this inside a transaction holding a row lock on the Session.
 */
export async function seatsTakenBySession(sessionIds: string[], db: Db = prisma, excludeOrderId?: string) {
  const taken = new Map<string, number>(sessionIds.map((id) => [id, 0]));
  if (!sessionIds.length) return taken;
  const items = await db.orderItem.findMany({
    where: {
      order: { sessionId: { in: sessionIds }, ...activeOrderWhere(), ...(excludeOrderId ? { id: { not: excludeOrderId } } : {}) },
    },
    select: { quantity: true, order: { select: { sessionId: true } } },
  });
  for (const i of items) taken.set(i.order.sessionId, (taken.get(i.order.sessionId) ?? 0) + i.quantity);
  const hosted = await db.session.findMany({ where: { id: { in: sessionIds } }, select: { id: true, hostCount: true } });
  for (const s of hosted) taken.set(s.id, (taken.get(s.id) ?? 0) + s.hostCount);
  return taken;
}

/** People going per session: paid, non-void tickets + the host's group. Unpaid holds don't count. */
export async function goingBySession(sessionIds: string[]) {
  const going = new Map<string, number>();
  if (!sessionIds.length) return going;
  const sessions = await prisma.session.findMany({
    where: { id: { in: sessionIds } },
    select: { id: true, hostCount: true },
  });
  for (const s of sessions) going.set(s.id, s.hostCount);
  const tickets = await prisma.ticket.findMany({
    where: { status: { not: "VOID" }, order: { status: "PAID", sessionId: { in: sessionIds } } },
    select: { order: { select: { sessionId: true } } },
  });
  for (const t of tickets) going.set(t.order.sessionId, (going.get(t.order.sessionId) ?? 0) + 1);
  return going;
}

/** Seats taken per ticket type for one session (for per-type caps). */
export async function seatsTakenByType(sessionId: string, db: Db = prisma, excludeOrderId?: string) {
  const items = await db.orderItem.findMany({
    where: { order: { sessionId, ...activeOrderWhere(), ...(excludeOrderId ? { id: { not: excludeOrderId } } : {}) } },
    select: { quantity: true, ticketTypeId: true },
  });
  const byType = new Map<string, number>();
  for (const i of items) byType.set(i.ticketTypeId, (byType.get(i.ticketTypeId) ?? 0) + i.quantity);
  return byType;
}

/** Takes a row lock on the session so concurrent buyers are serialised. Call inside a transaction. */
export async function lockSession(tx: Prisma.TransactionClient, sessionId: string) {
  await tx.$queryRaw`SELECT id FROM "Session" WHERE id = ${sessionId} FOR UPDATE`;
}
