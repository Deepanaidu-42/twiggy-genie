export type OrderLifecycleStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export const ORDER_LIFECYCLE_SEQUENCE: readonly OrderLifecycleStatus[] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

export const CANCELLABLE_ORDER_STATUSES: ReadonlySet<OrderLifecycleStatus> =
  new Set(["PLACED", "ACCEPTED"]);

export function getNextOrderStatus(
  current: OrderLifecycleStatus,
): OrderLifecycleStatus | null {
  const idx = ORDER_LIFECYCLE_SEQUENCE.indexOf(current);
  if (idx === -1 || idx >= ORDER_LIFECYCLE_SEQUENCE.length - 1) {
    return null;
  }
  return ORDER_LIFECYCLE_SEQUENCE[idx + 1] ?? null;
}

export function canCancelOrder(status: OrderLifecycleStatus): boolean {
  return CANCELLABLE_ORDER_STATUSES.has(status);
}

export function getStatusNote(status: OrderLifecycleStatus): string {
  switch (status) {
    case "PLACED":
      return "Order placed and sent to restaurant.";
    case "ACCEPTED":
      return "Restaurant accepted the order.";
    case "PREPARING":
      return "Kitchen is preparing your food.";
    case "OUT_FOR_DELIVERY":
      return "Delivery partner picked up your order and is on the way.";
    case "DELIVERED":
      return "Order delivered.";
    case "CANCELLED":
      return "Order cancelled by user.";
  }
}
