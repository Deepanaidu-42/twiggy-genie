import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  ReceiptText,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import {
  approveOrderHighValue,
  approveOrderStep1,
  placeApprovedOrder,
} from "../lib/api";
import type { Order, OrderPreview } from "../types/api";

interface OrderPreviewCardProps {
  token: string;
  preview: OrderPreview;
  placedOrder?: Order;
  onOrderPlaced: (order: Order) => void;
  onTrackOrder: (orderId: string) => void;
}

export function OrderPreviewCard({
  token,
  preview: initialPreview,
  placedOrder: initialPlacedOrder,
  onOrderPlaced,
  onTrackOrder,
}: OrderPreviewCardProps) {
  const [preview, setPreview] = useState<OrderPreview>(initialPreview);
  const [challengeToken, setChallengeToken] = useState<string | null>(
    initialPreview.highValueChallengeToken ?? null,
  );
  const [placedOrder, setPlacedOrder] = useState<Order | undefined>(
    initialPlacedOrder,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirmStep1 = async () => {
    setBusy(true);
    setError(null);
    try {
      const approved = await approveOrderStep1(token, preview.confirmationId);
      setPreview(approved);

      if (approved.status === "AWAITING_HIGH_VALUE_APPROVAL") {
        setChallengeToken(approved.highValueChallengeToken ?? null);
        return;
      }

      // Standard order (<= ₹2,000): user explicitly approved Step 1 -> place order
      const order = await placeApprovedOrder(token, approved.confirmationId);
      setPlacedOrder(order);
      onOrderPlaced(order);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to approve order preview.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmHighValueStep2 = async () => {
    if (!challengeToken) {
      setError("Missing high-value approval challenge token. Please create a new preview.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const confirmed = await approveOrderHighValue(
        token,
        preview.confirmationId,
        challengeToken,
      );
      setPreview(confirmed);
      setChallengeToken(null);

      const order = await placeApprovedOrder(token, confirmed.confirmationId);
      setPlacedOrder(order);
      onOrderPlaced(order);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to complete high-value order approval.",
      );
    } finally {
      setBusy(false);
    }
  };

  if (placedOrder) {
    return (
      <div
        className="mt-3 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-3"
        data-testid="order-placed-card"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 text-emerald-900 font-semibold">
            <CheckCircle2 className="w-5 h-5 text-emerald-600" aria-hidden="true" />
            Order Placed — {placedOrder.status}
          </div>
          <span className="font-mono text-xs text-emerald-800">
            ₹{placedOrder.total}
          </span>
        </div>
        <p className="text-xs text-emerald-800">
          Order ID: <code className="font-mono">{placedOrder.orderId}</code>
          {placedOrder.highValueApproved && " • High-value approval verified"}
        </p>
        <div className="flex items-center gap-3 text-xs text-emerald-900">
          <span className="inline-flex items-center gap-1">
            <Clock className="w-3.5 h-3.5" aria-hidden="true" />
            Est. {placedOrder.eta.etaMinutes} min
          </span>
          <span className="inline-flex items-center gap-1 truncate">
            <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            {placedOrder.deliveryAddress}
          </span>
        </div>
        <button
          type="button"
          onClick={() => onTrackOrder(placedOrder.orderId)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 cursor-pointer"
        >
          Track Order
        </button>
      </div>
    );
  }

  const awaitingHighValue = preview.status === "AWAITING_HIGH_VALUE_APPROVAL";
  const expiresLabel = new Date(preview.expiresAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <div
      className="mt-3 rounded-2xl border border-stone-200 bg-stone-50/80 p-4 space-y-3"
      data-testid="order-preview-card"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold text-stone-900 text-sm">
          <ReceiptText className="w-4 h-4 text-[#f0551d]" aria-hidden="true" />
          Order Preview — Awaiting Your Approval
        </div>
        <span className="text-[11px] text-stone-500 whitespace-nowrap">
          Expires {expiresLabel}
        </span>
      </div>

      {/* Budget warning (advisory only) */}
      {preview.budgetExceeded && preview.userBudget !== null && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          <AlertTriangle className="w-4 h-4 mt-0.5 text-amber-600 shrink-0" aria-hidden="true" />
          <span>
            <strong>Budget warning:</strong> Total ₹{preview.total} exceeds your
            default budget of ₹{preview.userBudget}
            {preview.budgetDelta !== null ? ` by ₹${preview.budgetDelta}` : ""}.
            This is a warning only — you may still confirm if you wish.
          </span>
        </div>
      )}

      {/* Mandatory > ₹2,000 additional approval warning */}
      {preview.requiresExtraApproval && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900"
        >
          <ShieldAlert className="w-4 h-4 mt-0.5 text-rose-600 shrink-0" aria-hidden="true" />
          <span>
            <strong>Additional approval required:</strong> Orders strictly above{" "}
            <strong>₹2,000</strong> require two explicit human confirmations
            before placing. Genie cannot approve this for you.
          </span>
        </div>
      )}

      {/* Items */}
      <ul className="divide-y divide-stone-200/80 rounded-xl bg-white border border-stone-200 px-3">
        {preview.items.map((item) => (
          <li
            key={item.dishId}
            className="flex items-center justify-between gap-2 py-2 text-xs"
          >
            <div className="min-w-0">
              <span className="font-medium text-stone-900">
                {item.quantity}× {item.name}
              </span>
              <span className="ml-1.5 text-[10px] uppercase text-stone-500">
                {item.vegType}
                {item.jainFriendly ? " • jain" : ""}
              </span>
            </div>
            <span className="font-medium text-stone-700 shrink-0">
              ₹{item.unitPrice} each
            </span>
          </li>
        ))}
      </ul>

      {/* Backend-computed pricing summary */}
      <div className="space-y-1 text-xs text-stone-700 px-1">
        <div className="flex justify-between">
          <span>Subtotal</span>
          <span>₹{preview.subtotal}</span>
        </div>
        <div className="flex justify-between">
          <span>Delivery fee</span>
          <span>₹{preview.deliveryFee}</span>
        </div>
        <div className="flex justify-between">
          <span>Taxes (GST)</span>
          <span>₹{preview.tax}</span>
        </div>
        <div className="flex justify-between pt-1.5 border-t border-stone-200 text-sm font-bold text-stone-900">
          <span>Total</span>
          <span>₹{preview.total}</span>
        </div>
      </div>

      {/* Address & ETA */}
      <div className="rounded-xl bg-white border border-stone-200 px-3 py-2 text-xs text-stone-600 space-y-1">
        <div className="flex items-start gap-1.5">
          <MapPin className="w-3.5 h-3.5 mt-0.5 text-stone-500 shrink-0" aria-hidden="true" />
          <span>{preview.deliveryAddress}</span>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <Clock className="w-3.5 h-3.5 text-stone-500 shrink-0" aria-hidden="true" />
          <span>
            Est. <strong>{preview.eta.etaMinutes} min</strong> (prep{" "}
            {preview.eta.prepMinutes}m + travel {preview.eta.travelMinutes}m)
          </span>
          <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-medium text-stone-600">
            {preview.eta.etaSource === "COORDINATES"
              ? `Coords${preview.eta.distanceKm !== null ? ` • ${preview.eta.distanceKm} km` : ""}`
              : preview.eta.etaSource === "CITY_CENTER_FALLBACK"
                ? "Approximate city fallback"
                : "Cross-city fallback"}
          </span>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
        >
          {error}
        </div>
      )}

      {/* Explicit Human Approval Actions */}
      <div className="pt-1">
        {!awaitingHighValue ? (
          <button
            type="button"
            disabled={busy}
            onClick={handleConfirmStep1}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#f0551d] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#d9430f] disabled:opacity-60 cursor-pointer"
          >
            {busy ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            )}
            {preview.requiresExtraApproval
              ? "Confirm Order Details (Step 1 of 2)"
              : "Confirm & Place Order"}
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={handleConfirmHighValueStep2}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-60 cursor-pointer"
          >
            {busy ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldAlert className="w-4 h-4" aria-hidden="true" />
            )}
            Explicitly Approve Order Over ₹2,000 (Step 2 of 2)
          </button>
        )}
        <p className="mt-1.5 text-[11px] text-stone-500 text-center">
          Preview ID:{" "}
          <code className="font-mono">{preview.confirmationId.slice(0, 8)}…</code>{" "}
          • Single-use &amp; requires your click.
        </p>
      </div>
    </div>
  );
}
