export type DietType = "veg" | "jain" | "eggetarian" | "nonveg";

export const DIET_OPTIONS: ReadonlyArray<{
  value: DietType;
  label: string;
  description: string;
}> = [
  { value: "veg", label: "Veg", description: "Vegetarian dishes only (no egg or meat)" },
  { value: "jain", label: "Jain", description: "Strict jain_friendly vegetarian dishes" },
  { value: "eggetarian", label: "Eggetarian", description: "Vegetarian and egg-based dishes" },
  { value: "nonveg", label: "Non-Veg", description: "All dishes respecting your allergens" },
];

export const ALLERGEN_OPTIONS = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;

export const CITY_OPTIONS = [
  "Bengaluru",
  "Chennai",
  "Delhi",
  "Hyderabad",
  "Mumbai",
  "Pune",
] as const;

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  diet: DietType;
  allergens: string[];
  city: string;
  budget: number | null;
  deliveryAddress: string | null;
  deliveryLat: number | null;
  deliveryLng: number | null;
  isEvalUser: boolean;
}

export interface PolicyWarning {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface EtaBreakdown {
  etaMinutes: number;
  prepMinutes: number;
  batchBufferMinutes?: number;
  travelMinutes: number;
  distanceKm: number | null;
  etaSource: "COORDINATES" | "CITY_CENTER_FALLBACK" | "CROSS_CITY_FALLBACK";
  isEstimated: boolean;
  crossCityDelivery: boolean;
  etaLabel?: string;
}

export interface CartItem {
  dishId: string;
  name: string;
  vegType: "veg" | "egg" | "nonveg";
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  prepMinutes: number;
  eligible: boolean;
}

export interface CartState {
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    isOpen: boolean;
    openHours: string;
  } | null;
  items: CartItem[];
  itemCount: number;
  subtotal: number;
  deliveryFee: number;
  tax: number;
  total: number;
  userBudget: number | null;
  budgetExceeded: boolean;
  budgetDelta: number | null;
  requiresExtraApproval: boolean;
  highValueThreshold: number;
  eta: EtaBreakdown | null;
  warnings: PolicyWarning[];
}

export interface OrderPreview {
  confirmationId: string;
  status:
    | "PREVIEWED"
    | "AWAITING_HIGH_VALUE_APPROVAL"
    | "CONFIRMED"
    | "HIGH_VALUE_CONFIRMED"
    | "CONSUMED"
    | "EXPIRED"
    | "CANCELLED";
  restaurantId: string;
  items: Array<{
    dishId: string;
    name: string;
    vegType: "veg" | "egg" | "nonveg";
    jainFriendly: boolean;
    allergens: string[];
    quantity: number;
    unitPrice: number;
    prepMinutes: number;
  }>;
  subtotal: number;
  deliveryFee: number;
  tax: number;
  total: number;
  userBudget: number | null;
  budgetExceeded: boolean;
  budgetDelta: number | null;
  requiresUserApproval: boolean;
  requiresExtraApproval: boolean;
  deliveryAddress: string;
  eta: EtaBreakdown;
  expiresAt: string;
  warnings: PolicyWarning[];
  approvalInstructions?: string;
  highValueChallengeToken?: string;
  nextStep?: string;
}

export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export interface Order {
  orderId: string;
  confirmationId: string;
  status: OrderStatus;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
  };
  items: Array<{
    dishId: string;
    name: string;
    vegType: string;
    allergens: string[];
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  subtotal: number;
  deliveryFee: number;
  tax: number;
  total: number;
  deliveryAddress: string;
  eta: EtaBreakdown;
  highValueApproved: boolean;
  canCancel: boolean;
  cancelledReason: string | null;
  cancelledAt: string | null;
  placedAt: string;
  updatedAt: string;
  timeline: Array<{
    fromStatus: OrderStatus | null;
    status: OrderStatus;
    note: string | null;
    at: string;
  }>;
}

export interface ConversationSummary {
  id: string;
  title: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ToolTraceEntry {
  callId: string;
  name: string;
  arguments: Record<string, unknown>;
  status: "running" | "success" | "error";
  durationMs?: number;
  errorCode?: string;
  errorMessage?: string;
  summary?: string;
  result?: Record<string, unknown>;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  toolTraces: ToolTraceEntry[];
  preview?: OrderPreview;
  placedOrder?: Order;
  isStreaming?: boolean;
  error?: string;
  createdAt: string;
}

export interface PersistedMessage {
  id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls?: Array<{
    callId: string;
    name: string;
    arguments: Record<string, unknown>;
  }> | null;
  toolResults?: Array<{
    callId: string;
    name: string;
    status: "success" | "error";
    durationMs?: number;
    errorCode?: string;
    errorMessage?: string;
    summary?: string;
  }> | null;
  createdAt: string;
}

export type GenieSseEvent =
  | { event: "session"; data: { conversationId: string; userMessageId: string } }
  | { event: "tools_discovered"; data: { tools: string[]; count: number } }
  | { event: "text_delta"; data: { text: string } }
  | {
      event: "tool_call";
      data: { callId: string; name: string; arguments: Record<string, unknown> };
    }
  | {
      event: "tool_result";
      data: {
        callId: string;
        name: string;
        status: "success" | "error";
        durationMs: number;
        errorCode?: string;
        errorMessage?: string;
        summary: string;
        result: Record<string, unknown>;
      };
    }
  | { event: "preview"; data: OrderPreview }
  | { event: "cart_update"; data: CartState }
  | { event: "order_update"; data: Order }
  | {
      event: "done";
      data: {
        conversationId: string;
        assistantMessageId: string;
        toolCallCount: number;
        finishedReason: "completed" | "max_steps";
        durationMs: number;
      };
    }
  | { event: "error"; data: { code: string; message: string } };
