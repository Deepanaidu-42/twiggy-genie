import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { loadSessionToken } from "../src/lib/session";

const mockUser = {
  id: "u-1",
  email: "eval-1@twiggy.local",
  name: "Eval User",
  diet: "jain" as const,
  allergens: ["peanut"],
  city: "Mumbai",
  budget: 450,
  deliveryAddress: null,
  deliveryLat: null,
  deliveryLng: null,
  isEvalUser: true,
};

describe("Onboarding and token creation", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("collects diet, allergens, city, and budget, calls POST /api/eval/token, and stores session token", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/eval/token")) {
        const body = JSON.parse(String(init?.body));
        expect(body).toEqual({
          diet: "jain",
          allergens: ["peanut"],
          city: "Mumbai",
          budget: 450,
        });
        return new Response(JSON.stringify({ token: "jwt-eval-token-123" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/profile")) {
        expect((init?.headers as Record<string, string>)?.Authorization).toBe(
          "Bearer jwt-eval-token-123",
        );
        return new Response(JSON.stringify({ user: mockUser }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/cart")) {
        return new Response(
          JSON.stringify({
            restaurant: null,
            items: [],
            itemCount: 0,
            subtotal: 0,
            deliveryFee: 0,
            tax: 0,
            total: 0,
            userBudget: 450,
            budgetExceeded: false,
            budgetDelta: null,
            requiresExtraApproval: false,
            highValueThreshold: 2000,
            eta: null,
            warnings: [],
          }),
          { status: 200 },
        );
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
      return new Response("Not Found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: /Jain/i }));
    await user.click(screen.getByRole("button", { name: /peanut/i }));
    await user.selectOptions(screen.getByLabelText(/City/i), "Mumbai");
    const budgetInput = screen.getByLabelText(/Default Budget/i);
    await user.clear(budgetInput);
    await user.type(budgetInput, "450");
    await user.click(
      screen.getByRole("button", { name: /Start Ordering with Genie/i }),
    );

    await waitFor(() => {
      expect(screen.getByText(/What are you craving today/i)).toBeInTheDocument();
    });
    expect(loadSessionToken()).toBe("jwt-eval-token-123");
    expect(screen.getByText("Budget ₹450")).toBeInTheDocument();
  });

  it("displays an error message when token creation fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: { code: "SERVER_ERROR", message: "Backend unavailable." },
          }),
          { status: 500, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const user = userEvent.setup();
    render(<App />);
    await user.click(
      screen.getByRole("button", { name: /Start Ordering with Genie/i }),
    );

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Backend unavailable.");
    });
    expect(loadSessionToken()).toBeNull();
  });
});
