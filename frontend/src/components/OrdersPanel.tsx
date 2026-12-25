import { useState } from "react";
import {
  CheckCircle2,
  Clock,
  FastForward,
  MapPin,
  Package,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { advanceOrderDemo, cancelOrderById } from "../lib/api";
import type { Order, OrderStatus } from "../types/api";

const LIFECYCLE_STEPS: readonly OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

function formatStatusLabel(status: OrderStatus): string {
  return status.replace(/_/g, " ");
}

interface OrdersPanelProps {
  token: string;
  orders: Order[];
  loading: boolean;
  error: string | null;
  highlightedOrderId?: string | null;
  onRefresh: () => void;
  onOrderUpdated: (order: Order) => void;
}

export function OrdersPanel({
  token,
  orders,
  loading,
  error,
  highlightedOrderId,
  onRefresh,
  onOrderUpdated,
}: OrdersPanelProps) {
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    orderId: string;
    kind: "success" | "error";
    message: string;
  } | null>(null);

  const handleCancel = async (orderId: string) => {
    setBusyOrderId(orderId);
    setFeedback(null);
    try {
      const updated = await cancelOrderById(token, orderId, "Cancelled by user in Genie UI");
      onOrderUpdated(updated);
      setFeedback({
        orderId,
        kind: "success",
        message: "Order cancelled successfully.",
      });
    } catch (err) {
      setFeedback({
        orderId,
        kind: "error",
        message: err instanceof Error ? err.message : "Could not cancel order.",
      });
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleAdvance = async (orderId: string) => {
    setBusyOrderId(orderId);
    setFeedback(null);
    try {
      const updated = await advanceOrderDemo(token, orderId);
      onOrderUpdated(updated);
      setFeedback({
        orderId,
        kind: "success",
        message: `Order advanced to ${formatStatusLabel(updated.status)}.`,
      });
    } catch (err) {
      setFeedback({
        orderId,
        kind: "error",
        message:
          err instanceof Error ? err.message : "Could not advance order status.",
      });
    } finally {
      setBusyOrderId(null);
    }
  };

  return (
    <div className="flex flex-col h-full overflow-y-auto scrollbar-thin p-4 sm:p-6 space-y-5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-xl font-bold text-stone-900">Your Orders</h2>
          <p className="text-xs text-stone-500">
            Track live order lifecycle status or cancel eligible orders.
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
          Refresh
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {orders.length === 0 && !loading && (
        <div className="py-16 text-center space-y-2 rounded-2xl border border-dashed border-stone-300 bg-white">
          <Package className="w-8 h-8 mx-auto text-stone-400" aria-hidden="true" />
          <p className="text-sm font-medium text-stone-700">No orders yet</p>
          <p className="text-xs text-stone-500">
            Confirmed orders placed through Genie will appear here.
          </p>
        </div>
      )}

      <div className="space-y-4">
        {orders.map((order) => {
          const currentIdx = LIFECYCLE_STEPS.indexOf(order.status);
          const isCancelled = order.status === "CANCELLED";
          const isDelivered = order.status === "DELIVERED";
          const isHighlighted = highlightedOrderId === order.orderId;
          const isBusy = busyOrderId === order.orderId;
          const orderFeedback =
            feedback?.orderId === order.orderId ? feedback : null;

          return (
            <article
              key={order.orderId}
              className={`rounded-2xl border bg-white p-5 space-y-4 shadow-xs ${
                isHighlighted ? "border-[#f0551d] ring-2 ring-[#f0551d]/15" : "border-stone-200"
              }`}
              data-testid={`order-card-${order.orderId}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="font-semibold text-stone-900">
                    {order.restaurant.name}
                  </h3>
                  <p className="text-xs text-stone-500">
                    {order.restaurant.cuisine} • {order.restaurant.city} • ID{" "}
                    <code className="font-mono">{order.orderId.slice(0, 8)}…</code>
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                      isCancelled
                        ? "bg-rose-100 text-rose-800"
                        : isDelivered
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-amber-100 text-amber-800"
                    }`}
                  >
                    {formatStatusLabel(order.status)}
                  </span>
                  <span className="font-bold text-sm text-stone-900">
                    ₹{order.total}
                  </span>
                </div>
              </div>

              {/* 5-step lifecycle stepper */}
              {!isCancelled ? (
                <ol
                  className="grid grid-cols-5 gap-1.5"
                  aria-label="Order status progress"
                >
                  {LIFECYCLE_STEPS.map((step, idx) => {
                    const reached = currentIdx >= idx;
                    return (
                      <li key={step} className="space-y-1.5">
                        <div
                          className={`h-1.5 rounded-full ${
                            reached ? "bg-[#f0551d]" : "bg-stone-200"
                          }`}
                        />
                        <div
                          className={`text-[10px] font-medium leading-tight ${
                            reached ? "text-stone-900" : "text-stone-400"
                          }`}
                        >
                          {formatStatusLabel(step)}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <div className="flex items-center gap-2 rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800">
                  <XCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    Cancelled{order.cancelledReason ? `: ${order.cancelledReason}` : ""}
                  </span>
                </div>
              )}

              {/* Items */}
              <ul className="text-xs text-stone-700 space-y-1 border-t border-stone-100 pt-3">
                {order.items.map((item) => (
                  <li key={item.dishId} className="flex justify-between">
                    <span>
                      {item.quantity}× {item.name}
                    </span>
                    <span>₹{item.lineTotal}</span>
                  </li>
                ))}
              </ul>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-500">
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                  Est. {order.eta.etaMinutes} min ({order.eta.etaSource})
                </span>
                <span className="inline-flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
                  {order.deliveryAddress}
                </span>
              </div>

              {/* Event timeline */}
              {order.timeline.length > 0 && (
                <div className="border-t border-stone-100 pt-3 space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                    Timeline
                  </p>
                  {order.timeline.map((evt, idx) => (
                    <div
                      key={`${evt.status}-${idx}`}
                      className="flex items-start justify-between gap-2 text-xs text-stone-600"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <CheckCircle2
                          className={`w-3.5 h-3.5 shrink-0 ${
                            evt.status === "CANCELLED"
                              ? "text-rose-500"
                              : "text-emerald-600"
                          }`}
                          aria-hidden="true"
                        />
                        <span>
                          <strong>{formatStatusLabel(evt.status)}</strong>
                          {evt.note ? ` — ${evt.note}` : ""}
                        </span>
                      </span>
                      <span className="text-[11px] text-stone-400 shrink-0">
                        {new Date(evt.at).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {orderFeedback && (
                <div
                  role={orderFeedback.kind === "error" ? "alert" : "status"}
                  className={`rounded-xl px-3 py-2 text-xs border ${
                    orderFeedback.kind === "error"
                      ? "border-rose-200 bg-rose-50 text-rose-800"
                      : "border-emerald-200 bg-emerald-50 text-emerald-800"
                  }`}
                >
                  {orderFeedback.message}
                </div>
              )}

              {/* Actions */}
              {!isCancelled && !isDelivered && (
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    disabled={isBusy || !order.canCancel}
                    onClick={() => handleCancel(order.orderId)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                    Cancel Order
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleAdvance(order.orderId)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-45 cursor-pointer"
                  >
                    <FastForward className="w-3.5 h-3.5" aria-hidden="true" />
                    Advance Status
                  </button>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}
