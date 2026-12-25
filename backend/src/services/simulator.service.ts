import { type PrismaClient } from "@prisma/client";
import { getNextOrderStatus, getStatusNote } from "../lib/order-lifecycle.js";

const ACTIVE_ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
] as const;

export class OrderLifecycleSimulator {
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly intervalMs: number,
  ) {}

  async tickOnce(): Promise<{ advancedCount: number }> {
    if (this.isTicking) {
      return { advancedCount: 0 };
    }
    this.isTicking = true;
    let advancedCount = 0;

    try {
      const activeOrders = await this.prisma.order.findMany({
        where: { status: { in: [...ACTIVE_ORDER_STATUSES] } },
        select: { id: true, status: true },
        take: 100,
      });

      for (const order of activeOrders) {
        const nextStatus = getNextOrderStatus(order.status);
        if (!nextStatus) {
          continue;
        }
        const advanced = await this.prisma.$transaction(async (tx) => {
          const res = await tx.order.updateMany({
            where: { id: order.id, status: order.status },
            data: { status: nextStatus },
          });
          if (res.count !== 1) {
            return false;
          }
          await tx.orderEvent.create({
            data: {
              orderId: order.id,
              fromStatus: order.status,
              toStatus: nextStatus,
              note: getStatusNote(nextStatus),
            },
          });
          return true;
        });
        if (advanced) {
          advancedCount++;
        }
      }

      return { advancedCount };
    } finally {
      this.isTicking = false;
    }
  }

  start(): void {
    if (this.timer || this.intervalMs <= 0) {
      return;
    }
    this.timer = setInterval(() => {
      void this.tickOnce().catch((err: unknown) => {
        console.error("Order lifecycle simulator tick failed:", err);
      });
    }, this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
