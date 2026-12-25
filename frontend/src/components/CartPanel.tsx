import {
  AlertTriangle,
  Clock,
  Minus,
  Plus,
  RefreshCw,
  ShoppingBag,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import type { CartState } from "../types/api";

interface CartPanelProps {
  cart: CartState | null;
  loading: boolean;
  error: string | null;
  busyDishId: string | null;
  previewBusy: boolean;
  onRefresh: () => void;
  onUpdateQuantity: (dishId: string, quantity: number) => void;
  onClearCart: () => void;
  onPreviewOrder: () => void;
}

export function CartPanel({
  cart,
  loading,
  error,
  busyDishId,
  previewBusy,
  onRefresh,
  onUpdateQuantity,
  onClearCart,
  onPreviewOrder,
}: CartPanelProps) {
  const hasItems = cart && cart.items.length > 0;

  return (
    <aside
      className="flex flex-col h-full bg-white border-l border-stone-200"
      aria-label="Live shopping cart"
    >
      <div className="flex items-center justify-between px-4 py-3.5 border-b border-stone-200">
        <div className="flex items-center gap-2 font-semibold text-stone-900">
          <ShoppingBag className="w-4 h-4 text-[#f0551d]" aria-hidden="true" />
          <span>Your Cart</span>
          {cart && cart.itemCount > 0 && (
            <span className="rounded-full bg-[#fff4ee] text-[#d9430f] px-2 py-0.5 text-xs font-semibold">
              {cart.itemCount}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          aria-label="Refresh cart"
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-stone-600 hover:bg-stone-100 disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
          Refresh
        </button>
      </div>

      <div className="flex-1 overflow-y-auto scrollbar-thin p-4 space-y-4">
        {error && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
          >
            {error}
          </div>
        )}

        {!hasItems && !loading && (
          <div className="py-14 text-center space-y-2">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-stone-100 flex items-center justify-center">
              <ShoppingBag className="w-5 h-5 text-stone-400" aria-hidden="true" />
            </div>
            <p className="text-sm font-medium text-stone-700">
              Your cart is empty
            </p>
            <p className="text-xs text-stone-500 max-w-[200px] mx-auto">
              Ask Genie to search restaurants and add safe dishes for you.
            </p>
          </div>
        )}

        {hasItems && cart.restaurant && (
          <>
            <div className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-sm text-stone-900">
                    {cart.restaurant.name}
                  </p>
                  <p className="text-xs text-stone-500">
                    {cart.restaurant.cuisine} • {cart.restaurant.city}
                  </p>
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    cart.restaurant.isOpen
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-rose-100 text-rose-800"
                  }`}
                >
                  {cart.restaurant.isOpen ? "Open" : "Closed"}
                </span>
              </div>
              {cart.eta && (
                <div className="mt-2 flex items-center gap-1.5 text-xs text-stone-600">
                  <Clock className="w-3.5 h-3.5 text-stone-400" aria-hidden="true" />
                  <span>
                    Est. {cart.eta.etaMinutes} min{" "}
                    <span className="text-stone-400">
                      ({cart.eta.etaSource === "COORDINATES" ? "coords" : "approx fallback"})
                    </span>
                  </span>
                </div>
              )}
            </div>

            <ul className="space-y-2.5">
              {cart.items.map((item) => {
                const isBusy = busyDishId === item.dishId;
                return (
                  <li
                    key={item.dishId}
                    className="rounded-xl border border-stone-200 p-3 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-stone-900 truncate">
                          {item.name}
                        </p>
                        <p className="text-[11px] text-stone-500">
                          ₹{item.unitPrice} • {item.vegType}
                          {item.jainFriendly ? " • jain" : ""}
                          {item.spiceLevel === 0 ? " • no spice" : ` • spice ${item.spiceLevel}`}
                        </p>
                      </div>
                      <span className="text-sm font-semibold text-stone-900 shrink-0">
                        ₹{item.lineTotal}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <div className="inline-flex items-center rounded-lg border border-stone-200 bg-stone-50">
                        <button
                          type="button"
                          disabled={isBusy}
                          aria-label={`Decrease quantity of ${item.name}`}
                          onClick={() =>
                            onUpdateQuantity(item.dishId, item.quantity - 1)
                          }
                          className="p-1.5 text-stone-600 hover:text-stone-900 disabled:opacity-40 cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <span className="px-2.5 text-xs font-semibold text-stone-900">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          disabled={isBusy}
                          aria-label={`Increase quantity of ${item.name}`}
                          onClick={() =>
                            onUpdateQuantity(item.dishId, item.quantity + 1)
                          }
                          className="p-1.5 text-stone-600 hover:text-stone-900 disabled:opacity-40 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled={isBusy}
                        aria-label={`Remove ${item.name}`}
                        onClick={() => onUpdateQuantity(item.dishId, 0)}
                        className="p-1.5 text-stone-400 hover:text-rose-600 disabled:opacity-40 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>

            {cart.budgetExceeded && cart.userBudget !== null && (
              <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-600" aria-hidden="true" />
                <span>
                  Exceeds your ₹{cart.userBudget} default budget by ₹
                  {cart.budgetDelta ?? 0} (warning only).
                </span>
              </div>
            )}

            {cart.requiresExtraApproval && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
                <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0 text-rose-600" aria-hidden="true" />
                <span>
                  Total exceeds ₹2,000 — requires extra human approval at checkout.
                </span>
              </div>
            )}
          </>
        )}
      </div>

      {hasItems && (
        <div className="border-t border-stone-200 p-4 space-y-3 bg-stone-50/60">
          <div className="space-y-1 text-xs text-stone-700">
            <div className="flex justify-between">
              <span>Subtotal</span>
              <span data-testid="cart-subtotal">₹{cart.subtotal}</span>
            </div>
            <div className="flex justify-between">
              <span>Delivery fee</span>
              <span data-testid="cart-delivery">₹{cart.deliveryFee}</span>
            </div>
            <div className="flex justify-between">
              <span>Taxes (GST)</span>
              <span data-testid="cart-tax">₹{cart.tax}</span>
            </div>
            <div className="flex justify-between pt-2 border-t border-stone-200 text-sm font-bold text-stone-900">
              <span>Total</span>
              <span data-testid="cart-total">₹{cart.total}</span>
            </div>
          </div>

          <button
            type="button"
            disabled={previewBusy || !cart.restaurant?.isOpen}
            onClick={onPreviewOrder}
            className="w-full rounded-xl bg-[#f0551d] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#d9430f] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            {previewBusy ? "Creating preview..." : "Preview Order"}
          </button>

          <button
            type="button"
            onClick={onClearCart}
            className="w-full rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-medium text-stone-600 hover:text-rose-700 hover:border-rose-200 cursor-pointer"
          >
            Clear Cart
          </button>
        </div>
      )}
    </aside>
  );
}
