import type {
  CartState,
  ConversationSummary,
  DietType,
  GenieSseEvent,
  Order,
  OrderPreview,
  PersistedMessage,
  UserProfile,
} from "../types/api";
import { consumeSseStream } from "./sse";

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(
  path: string,
  options: RequestInit & { token?: string } = {},
): Promise<T> {
  const { token, headers, ...rest } = options;
  const response = await fetch(`${API_BASE}${path}`, {
    ...rest,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
  });

  if (!response.ok) {
    let code = `HTTP_${response.status}`;
    let message = `Request failed (${response.status}).`;
    try {
      const body = (await response.json()) as {
        error?: { code?: string; message?: string };
      };
      if (body.error?.code) code = body.error.code;
      if (body.error?.message) message = body.error.message;
    } catch {
      // Ignore non-JSON error bodies
    }
    throw new ApiClientError(response.status, code, message);
  }

  return (await response.json()) as T;
}

export async function createEvalSession(input: {
  diet: DietType;
  allergens: string[];
  city: string;
  budget: number | null;
}): Promise<{ token: string; user: UserProfile }> {
  const { token } = await requestJson<{ token: string }>("/api/eval/token", {
    method: "POST",
    body: JSON.stringify({
      diet: input.diet,
      allergens: input.allergens,
      city: input.city,
      ...(input.budget !== null ? { budget: input.budget } : {}),
    }),
  });
  const { user } = await requestJson<{ user: UserProfile }>("/api/profile", {
    token,
  });
  return { token, user };
}

export async function fetchProfile(token: string): Promise<UserProfile> {
  const { user } = await requestJson<{ user: UserProfile }>("/api/profile", {
    token,
  });
  return user;
}

export async function fetchCart(token: string): Promise<CartState> {
  return requestJson<CartState>("/api/cart", { token });
}

export async function updateCartItem(
  token: string,
  dishId: string,
  quantity: number,
): Promise<CartState> {
  return requestJson<CartState>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
    method: "PATCH",
    token,
    body: JSON.stringify({ quantity }),
  });
}

export async function clearCart(token: string): Promise<CartState> {
  return requestJson<CartState>("/api/cart", {
    method: "DELETE",
    token,
  });
}

export async function createOrderPreview(
  token: string,
  input?: { deliveryAddress?: string },
): Promise<OrderPreview> {
  return requestJson<OrderPreview>("/api/orders/preview", {
    method: "POST",
    token,
    body: JSON.stringify(input ?? {}),
  });
}

export async function approveOrderStep1(
  token: string,
  confirmationId: string,
): Promise<OrderPreview> {
  return requestJson<OrderPreview>(
    `/api/orders/${encodeURIComponent(confirmationId)}/approve`,
    {
      method: "POST",
      token,
      body: JSON.stringify({ channel: "GENIE_UI" }),
    },
  );
}

export async function approveOrderHighValue(
  token: string,
  confirmationId: string,
  challengeToken: string,
): Promise<OrderPreview> {
  return requestJson<OrderPreview>(
    `/api/orders/${encodeURIComponent(confirmationId)}/approve-high-value`,
    {
      method: "POST",
      token,
      body: JSON.stringify({ challengeToken }),
    },
  );
}

export async function placeApprovedOrder(
  token: string,
  confirmationId: string,
): Promise<Order> {
  return requestJson<Order>("/api/orders", {
    method: "POST",
    token,
    body: JSON.stringify({ confirmationId }),
  });
}

export async function fetchOrders(
  token: string,
): Promise<{ orders: Order[]; total: number }> {
  return requestJson<{ orders: Order[]; total: number }>("/api/orders", {
    token,
  });
}

export async function fetchOrderById(
  token: string,
  orderId: string,
): Promise<Order> {
  return requestJson<Order>(`/api/orders/${encodeURIComponent(orderId)}`, {
    token,
  });
}

export async function cancelOrderById(
  token: string,
  orderId: string,
  reason?: string,
): Promise<Order> {
  return requestJson<Order>(
    `/api/orders/${encodeURIComponent(orderId)}/cancel`,
    {
      method: "POST",
      token,
      body: JSON.stringify(reason ? { reason } : {}),
    },
  );
}

export async function advanceOrderDemo(
  token: string,
  orderId: string,
): Promise<Order> {
  return requestJson<Order>(
    `/api/orders/${encodeURIComponent(orderId)}/advance`,
    {
      method: "POST",
      token,
    },
  );
}

export async function fetchConversations(
  token: string,
): Promise<{ conversations: ConversationSummary[]; total: number }> {
  return requestJson<{ conversations: ConversationSummary[]; total: number }>(
    "/api/conversations",
    { token },
  );
}

export async function createNewConversation(
  token: string,
  title?: string,
): Promise<ConversationSummary> {
  const { conversation } = await requestJson<{
    conversation: ConversationSummary;
  }>("/api/conversations", {
    method: "POST",
    token,
    body: JSON.stringify(title ? { title } : {}),
  });
  return { ...conversation, messageCount: 0 };
}

export async function fetchConversationMessages(
  token: string,
  conversationId: string,
): Promise<{ messages: PersistedMessage[] }> {
  return requestJson<{ messages: PersistedMessage[] }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
    { token },
  );
}

export async function deleteConversationById(
  token: string,
  conversationId: string,
): Promise<void> {
  await requestJson(`/api/conversations/${encodeURIComponent(conversationId)}`, {
    method: "DELETE",
    token,
  });
}

export async function streamGenieChat(params: {
  token: string;
  message: string;
  conversationId?: string;
  signal?: AbortSignal;
  onEvent: (event: GenieSseEvent) => void;
}): Promise<void> {
  const response = await fetch(`${API_BASE}/api/chat`, {
    method: "POST",
    signal: params.signal,
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      Authorization: `Bearer ${params.token}`,
    },
    body: JSON.stringify({
      message: params.message,
      ...(params.conversationId ? { conversationId: params.conversationId } : {}),
    }),
  });

  if (!response.ok) {
    let code = `HTTP_${response.status}`;
    let message = `Chat request failed (${response.status}).`;
    try {
      const body = (await response.json()) as {
        error?: { code?: string; message?: string };
      };
      if (body.error?.code) code = body.error.code;
      if (body.error?.message) message = body.error.message;
    } catch {
      // Ignore non-JSON error bodies
    }
    throw new ApiClientError(response.status, code, message);
  }

  await consumeSseStream(response, params.onEvent, params.signal);
}
