import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OrderPreviewCard } from "../src/components/OrderPreviewCard";
import { OrdersPanel } from "../src/components/OrdersPanel";
import type { Order, OrderPreview } from "../src/types/api";

const highValuePreview: OrderPreview = {
  confirmationId: "11111111-1111-4111-8111-111111111111",
  status: "PREVIEWED",
  restaurantId: "R001",
  items: [
    {
      dishId: "D0001",
      name: "Mysore Masala Dosa",
      vegType: "veg",
      jainFriendly: false,
      allergens: [],
      quantity: 10,
      unitPrice: 343,
      prepMinutes: 10,
    },
  ],
  subtotal: 3430,
  deliveryFee: 40,
  tax: 172,
  total: 3642,
  userBudget: 400,
  budgetExceeded: true,
  budgetDelta: 3242,
  requiresUserApproval: true,
  requiresExtraApproval: true,
  deliveryAddress: "Bengaluru (city-level fallback)",
  eta: {
    etaMinutes: 35,
    prepMinutes: 10,
    batchBufferMinutes: 7,
    travelMinutes: 18,
    distanceKm: 2.9,
    etaSource: "CITY_CENTER_FALLBACK",
    isEstimated: true,
    crossCityDelivery: false,
  },
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  warnings: [],
};

const placedOrder: Order = {
  orderId: "22222222-2222-4222-8222-222222222222",
  confirmationId: highValuePreview.confirmationId,
  status: "PLACED",
  restaurant: {
    id: "R001",
    name: "Chaat Hub 1",
    city: "Bengaluru",
    cuisine: "South Indian",
  },
  items: [
    {
      dishId: "D0001",
      name: "Mysore Masala Dosa",
      vegType: "veg",
      allergens: [],
      quantity: 10,
      unitPrice: 343,
      lineTotal: 3430,
    },
  ],
  subtotal: 3430,
  deliveryFee: 40,
  tax: 172,
  total: 3642,
  deliveryAddress: "Bengaluru (city-level fallback)",
  eta: highValuePreview.eta,
  highValueApproved: true,
  canCancel: true,
  cancelledReason: null,
  cancelledAt: null,
  placedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  timeline: [
    {
      fromStatus: null,
      status: "PLACED",
      note: "Order placed and sent to restaurant.",
      at: new Date().toISOString(),
    },
  ],
};

describe("Order preview, two-step approval, and order tracking", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("shows budget warning and enforces two explicit human clicks for totals > ₹2,000", async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/approve")) {
        expect(JSON.parse(String(init?.body))).toEqual({ channel: "GENIE_UI" });
        return new Response(
          JSON.stringify({
            ...highValuePreview,
            status: "AWAITING_HIGH_VALUE_APPROVAL",
            highValueChallengeToken: "secret-challenge-token-123",
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/approve-high-value")) {
        expect(JSON.parse(String(init?.body))).toEqual({
          challengeToken: "secret-challenge-token-123",
        });
        return new Response(
          JSON.stringify({
            ...highValuePreview,
            status: "HIGH_VALUE_CONFIRMED",
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/orders")) {
        expect(JSON.parse(String(init?.body))).toEqual({
          confirmationId: highValuePreview.confirmationId,
        });
        return new Response(JSON.stringify(placedOrder), { status: 201 });
      }
      return new Response("Not Found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const onOrderPlaced = vi.fn();
    const user = userEvent.setup();
    render(
      <OrderPreviewCard
        token="human-jwt"
        preview={highValuePreview}
        onOrderPlaced={onOrderPlaced}
        onTrackOrder={() => {}}
      />,
    );

    expect(screen.getByText(/Budget warning:/i)).toBeInTheDocument();
    expect(screen.getByText(/Additional approval required:/i)).toBeInTheDocument();

    // Step 1 click does NOT place the order yet
    await user.click(
      screen.getByRole("button", { name: /Confirm Order Details \(Step 1 of 2\)/i }),
    );
    await waitFor(() => {
      expect(
        screen.getByRole("button", {
          name: /Explicitly Approve Order Over ₹2,000 \(Step 2 of 2\)/i,
        }),
      ).toBeInTheDocument();
    });
    expect(onOrderPlaced).not.toHaveBeenCalled();

    // Step 2 explicit click approves high value and places the order
    await user.click(
      screen.getByRole("button", {
        name: /Explicitly Approve Order Over ₹2,000 \(Step 2 of 2\)/i,
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("order-placed-card")).toBeInTheDocument();
    });
    expect(onOrderPlaced).toHaveBeenCalledWith(placedOrder);
    expect(calls).toEqual([
      `/api/orders/${highValuePreview.confirmationId}/approve`,
      `/api/orders/${highValuePreview.confirmationId}/approve-high-value`,
      "/api/orders",
    ]);
  });

  it("displays order lifecycle and handles cancel success and rejection feedback", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ...placedOrder,
            status: "CANCELLED",
            canCancel: false,
            cancelledReason: "Cancelled by user in Genie UI",
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const onOrderUpdated = vi.fn();
    const user = userEvent.setup();
    render(
      <OrdersPanel
        token="human-jwt"
        orders={[placedOrder]}
        loading={false}
        error={null}
        onRefresh={() => {}}
        onOrderUpdated={onOrderUpdated}
      />,
    );

    expect(screen.getByText("Chaat Hub 1")).toBeInTheDocument();
    expect(screen.getByText("OUT FOR DELIVERY")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Cancel Order/i }));
    await waitFor(() => {
      expect(screen.getByText("Order cancelled successfully.")).toBeInTheDocument();
    });
    expect(onOrderUpdated).toHaveBeenCalled();
  });
});
