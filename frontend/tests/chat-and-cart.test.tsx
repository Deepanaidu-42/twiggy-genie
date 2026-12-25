import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatWorkspace } from "../src/components/ChatWorkspace";
import type { CartState, UserProfile } from "../src/types/api";

const userProfile: UserProfile = {
  id: "u-1",
  email: "u1@twiggy.local",
  name: "Test User",
  diet: "veg",
  allergens: ["peanut"],
  city: "Bengaluru",
  budget: 500,
  deliveryAddress: null,
  deliveryLat: null,
  deliveryLng: null,
  isEvalUser: true,
};

const emptyCart: CartState = {
  restaurant: null,
  items: [],
  itemCount: 0,
  subtotal: 0,
  deliveryFee: 0,
  tax: 0,
  total: 0,
  userBudget: 500,
  budgetExceeded: false,
  budgetDelta: null,
  requiresExtraApproval: false,
  highValueThreshold: 2000,
  eta: null,
  warnings: [],
};

const populatedCart: CartState = {
  restaurant: {
    id: "R001",
    name: "Chaat Hub 1",
    city: "Bengaluru",
    cuisine: "South Indian",
    isOpen: true,
    openHours: "10:00-23:00",
  },
  items: [
    {
      dishId: "D0001",
      name: "Mysore Masala Dosa",
      vegType: "veg",
      jainFriendly: false,
      spiceLevel: 4,
      allergens: [],
      quantity: 1,
      unitPrice: 343,
      lineTotal: 343,
      prepMinutes: 10,
      eligible: true,
    },
  ],
  itemCount: 1,
  subtotal: 343,
  deliveryFee: 40,
  tax: 17,
  total: 400,
  userBudget: 500,
  budgetExceeded: false,
  budgetDelta: null,
  requiresExtraApproval: false,
  highValueThreshold: 2000,
  eta: {
    etaMinutes: 30,
    prepMinutes: 10,
    travelMinutes: 20,
    distanceKm: 3.1,
    etaSource: "CITY_CENTER_FALLBACK",
    isEstimated: true,
    crossCityDelivery: false,
  },
  warnings: [],
};

function makeSseResponse(events: Array<{ event: string; data: unknown }>) {
  const encoder = new TextEncoder();
  const text = events
    .map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`)
    .join("");
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("Chat streaming, visible tool traces, and live cart updates", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("streams text, displays visible tool calls/results, and updates cart from SSE cart_update", async () => {
    let cartFetchCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/cart")) {
        cartFetchCount++;
        return new Response(
          JSON.stringify(cartFetchCount > 1 ? populatedCart : emptyCart),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/conversations")) {
        return new Response(
          JSON.stringify({
            conversations: [
              {
                id: "conv-1",
                title: "Dosa order",
                messageCount: 2,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            ],
            total: 1,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/orders")) {
        return new Response(JSON.stringify({ orders: [], total: 0 }), {
          status: 200,
        });
      }
      if (url.endsWith("/api/chat")) {
        return makeSseResponse([
          { event: "session", data: { conversationId: "conv-1", userMessageId: "m-u1" } },
          { event: "tools_discovered", data: { tools: ["add_to_cart"], count: 1 } },
          {
            event: "tool_call",
            data: {
              callId: "c1",
              name: "add_to_cart",
              arguments: { dishId: "D0001", quantity: 1 },
            },
          },
          {
            event: "tool_result",
            data: {
              callId: "c1",
              name: "add_to_cart",
              status: "success",
              durationMs: 42,
              summary: "Added 1× Mysore Masala Dosa to cart.",
              result: { addedItem: { dishId: "D0001" } },
            },
          },
          {
            event: "tool_call",
            data: {
              callId: "c2",
              name: "add_to_cart",
              arguments: { dishId: "D0002", quantity: 1 },
            },
          },
          {
            event: "tool_result",
            data: {
              callId: "c2",
              name: "add_to_cart",
              status: "error",
              durationMs: 18,
              errorCode: "DIET_VIOLATION",
              errorMessage: "Dish is nonveg.",
              summary: "add_to_cart failed (DIET_VIOLATION): Dish is nonveg.",
              result: { error: { code: "DIET_VIOLATION" } },
            },
          },
          { event: "cart_update", data: populatedCart },
          { event: "text_delta", data: { text: "Added Mysore Masala Dosa " } },
          { event: "text_delta", data: { text: "and blocked the non-veg item." } },
          {
            event: "done",
            data: {
              conversationId: "conv-1",
              assistantMessageId: "m-a1",
              toolCallCount: 2,
              finishedReason: "completed",
              durationMs: 150,
            },
          },
        ]);
      }
      return new Response("Not Found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(
      <ChatWorkspace token="tok-1" user={userProfile} onSignOut={() => {}} />,
    );

    await user.type(
      screen.getByLabelText(/Message Twiggy Genie/i),
      "Add Mysore Masala Dosa",
    );
    await user.click(screen.getByRole("button", { name: /Send message/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/Added Mysore Masala Dosa and blocked the non-veg item/i),
      ).toBeInTheDocument();
    });

    // Visible tool traces (success & error)
    const traces = screen.getAllByTestId("tool-trace-add_to_cart");
    expect(traces).toHaveLength(2);
    expect(screen.getByText("DIET_VIOLATION")).toBeInTheDocument();
    expect(
      screen.getByText("Added 1× Mysore Masala Dosa to cart."),
    ).toBeInTheDocument();

    // Cart panel updated live from SSE cart_update
    expect(screen.getAllByText("Chaat Hub 1").length).toBeGreaterThan(0);
    expect(screen.getByTestId("cart-total")).toHaveTextContent("₹400");
    expect(screen.getByTestId("cart-tax")).toHaveTextContent("₹17");

    // Manual cart refresh triggers another GET /api/cart
    await user.click(screen.getByRole("button", { name: /Refresh cart/i }));
    await waitFor(() => expect(cartFetchCount).toBeGreaterThanOrEqual(2));
  });

  it("shows clear error state when /api/chat returns an HTTP error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/api/cart")) {
          return new Response(JSON.stringify(emptyCart), { status: 200 });
        }
        if (url.endsWith("/api/conversations")) {
          return new Response(JSON.stringify({ conversations: [], total: 0 }), {
            status: 200,
          });
        }
        if (url.endsWith("/api/orders")) {
          return new Response(JSON.stringify({ orders: [], total: 0 }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({
            error: {
              code: "GEMINI_NOT_CONFIGURED",
              message: "GEMINI_API_KEY is not configured on the server.",
            },
          }),
          { status: 503, headers: { "Content-Type": "application/json" } },
        );
      }),
    );

    const user = userEvent.setup();
    render(
      <ChatWorkspace token="tok-1" user={userProfile} onSignOut={() => {}} />,
    );
    await user.type(screen.getByLabelText(/Message Twiggy Genie/i), "Hello");
    await user.click(screen.getByRole("button", { name: /Send message/i }));

    await waitFor(() => {
      expect(screen.getAllByRole("alert")[0]).toHaveTextContent(
        "GEMINI_API_KEY is not configured",
      );
    });
  });
});
