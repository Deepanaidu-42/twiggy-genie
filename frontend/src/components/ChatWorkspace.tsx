import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  AlertCircle,
  LogOut,
  Menu,
  MessageSquare,
  Package,
  Plus,
  Send,
  ShoppingBag,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  clearCart,
  createNewConversation,
  createOrderPreview,
  deleteConversationById,
  fetchCart,
  fetchConversationMessages,
  fetchConversations,
  fetchOrders,
  streamGenieChat,
  updateCartItem,
} from "../lib/api";
import type {
  CartState,
  ChatMessage,
  ConversationSummary,
  GenieSseEvent,
  Order,
  PersistedMessage,
  ToolTraceEntry,
  UserProfile,
} from "../types/api";
import { CartPanel } from "./CartPanel";
import { OrderPreviewCard } from "./OrderPreviewCard";
import { OrdersPanel } from "./OrdersPanel";
import { ToolTraceCard } from "./ToolTraceCard";

interface ChatWorkspaceProps {
  token: string;
  user: UserProfile;
  onSignOut: () => void;
}

function hydratePersistedMessages(messages: PersistedMessage[]): ChatMessage[] {
  return messages.map((m) => {
    const traces: ToolTraceEntry[] = [];
    if (Array.isArray(m.toolCalls)) {
      const resultMap = new Map(
        (m.toolResults ?? []).map((r) => [r.callId, r]),
      );
      for (const tc of m.toolCalls) {
        const res = resultMap.get(tc.callId);
        traces.push({
          callId: tc.callId,
          name: tc.name,
          arguments: tc.arguments,
          status: res?.status ?? "success",
          durationMs: res?.durationMs,
          errorCode: res?.errorCode,
          errorMessage: res?.errorMessage,
          summary: res?.summary,
        });
      }
    }
    return {
      id: m.id,
      role: m.role,
      content: m.content,
      toolTraces: traces,
      createdAt: m.createdAt,
    };
  });
}

function buildQuickPrompts(user: UserProfile): string[] {
  const allergyNote =
    user.allergens.length > 0
      ? ` without ${user.allergens.join(" or ")}`
      : "";
  const budgetNote = user.budget ? ` under ₹${user.budget}` : "";
  return [
    `Find top ${user.diet} restaurants in ${user.city}${allergyNote}`,
    `Suggest a quick ${user.diet} meal${budgetNote}${allergyNote}`,
    "Show me what's currently in my cart",
    "Order something nice",
  ];
}

export function ChatWorkspace({ token, user, onSignOut }: ChatWorkspaceProps) {
  const [activeTab, setActiveTab] = useState<"chat" | "orders">("chat");
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [discoveredTools, setDiscoveredTools] = useState<string[]>([]);

  const [cart, setCart] = useState<CartState | null>(null);
  const [cartLoading, setCartLoading] = useState(false);
  const [cartError, setCartError] = useState<string | null>(null);
  const [busyDishId, setBusyDishId] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);

  const [orders, setOrders] = useState<Order[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [highlightedOrderId, setHighlightedOrderId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const refreshCart = useCallback(async () => {
    setCartLoading(true);
    setCartError(null);
    try {
      const next = await fetchCart(token);
      setCart(next);
    } catch (err) {
      setCartError(err instanceof Error ? err.message : "Failed to load cart.");
    } finally {
      setCartLoading(false);
    }
  }, [token]);

  const refreshConversations = useCallback(async () => {
    try {
      const res = await fetchConversations(token);
      setConversations(res.conversations);
    } catch {
      // Non-fatal on initial load
    }
  }, [token]);

  const refreshOrders = useCallback(async () => {
    setOrdersLoading(true);
    setOrdersError(null);
    try {
      const res = await fetchOrders(token);
      setOrders(res.orders);
    } catch (err) {
      setOrdersError(err instanceof Error ? err.message : "Failed to load orders.");
    } finally {
      setOrdersLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void refreshCart();
    void refreshConversations();
    void refreshOrders();
    return () => {
      abortRef.current?.abort();
    };
  }, [refreshCart, refreshConversations, refreshOrders]);

  useEffect(() => {
    if (typeof messagesEndRef.current?.scrollIntoView === "function") {
      messagesEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, isStreaming]);

  const handleSelectConversation = async (conversationId: string) => {
    if (isStreaming) return;
    setChatError(null);
    setActiveTab("chat");
    setMobileSidebarOpen(false);
    try {
      const res = await fetchConversationMessages(token, conversationId);
      setActiveConversationId(conversationId);
      setMessages(hydratePersistedMessages(res.messages));
    } catch (err) {
      setChatError(
        err instanceof Error ? err.message : "Could not load conversation.",
      );
    }
  };

  const handleNewChat = async () => {
    if (isStreaming) return;
    setChatError(null);
    setActiveTab("chat");
    setMobileSidebarOpen(false);
    try {
      const conv = await createNewConversation(token);
      setConversations((prev) => [conv, ...prev]);
      setActiveConversationId(conv.id);
      setMessages([]);
    } catch (err) {
      setChatError(
        err instanceof Error ? err.message : "Could not create conversation.",
      );
    }
  };

  const handleDeleteConversation = async (conversationId: string) => {
    try {
      await deleteConversationById(token, conversationId);
      setConversations((prev) => prev.filter((c) => c.id !== conversationId));
      if (activeConversationId === conversationId) {
        setActiveConversationId(null);
        setMessages([]);
      }
    } catch (err) {
      setChatError(
        err instanceof Error ? err.message : "Could not delete conversation.",
      );
    }
  };

  const sendMessage = async (rawText: string) => {
    const message = rawText.trim();
    if (!message || isStreaming) return;

    setChatError(null);
    setActiveTab("chat");
    setInput("");
    setIsStreaming(true);

    const userTempId = `u-${Date.now()}`;
    const assistantTempId = `a-${Date.now()}`;

    setMessages((prev) => [
      ...prev,
      {
        id: userTempId,
        role: "user",
        content: message,
        toolTraces: [],
        createdAt: new Date().toISOString(),
      },
      {
        id: assistantTempId,
        role: "assistant",
        content: "",
        toolTraces: [],
        isStreaming: true,
        createdAt: new Date().toISOString(),
      },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;

    const handleSseEvent = (evt: GenieSseEvent) => {
      if (evt.event === "session") {
        setActiveConversationId(evt.data.conversationId);
        void refreshConversations();
        return;
      }

      if (evt.event === "tools_discovered") {
        setDiscoveredTools(evt.data.tools);
        return;
      }

      if (evt.event === "text_delta") {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantTempId
              ? { ...m, content: m.content + evt.data.text }
              : m,
          ),
        );
        return;
      }

      if (evt.event === "tool_call") {
        const entry: ToolTraceEntry = {
          callId: evt.data.callId,
          name: evt.data.name,
          arguments: evt.data.arguments,
          status: "running",
        };
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantTempId
              ? { ...m, toolTraces: [...m.toolTraces, entry] }
              : m,
          ),
        );
        return;
      }

      if (evt.event === "tool_result") {
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== assistantTempId) return m;
            const nextTraces = m.toolTraces.map((tr) =>
              tr.callId === evt.data.callId
                ? {
                    ...tr,
                    status: evt.data.status,
                    durationMs: evt.data.durationMs,
                    errorCode: evt.data.errorCode,
                    errorMessage: evt.data.errorMessage,
                    summary: evt.data.summary,
                    result: evt.data.result,
                  }
                : tr,
            );
            return { ...m, toolTraces: nextTraces };
          }),
        );
        return;
      }

      if (evt.event === "cart_update") {
        setCart(evt.data);
        return;
      }

      if (evt.event === "preview") {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantTempId ? { ...m, preview: evt.data } : m,
          ),
        );
        return;
      }

      if (evt.event === "order_update") {
        const updatedOrder = evt.data;
        setOrders((prev) => {
          const exists = prev.some((o) => o.orderId === updatedOrder.orderId);
          return exists
            ? prev.map((o) =>
                o.orderId === updatedOrder.orderId ? updatedOrder : o,
              )
            : [updatedOrder, ...prev];
        });
        if (updatedOrder.status === "PLACED") {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantTempId ? { ...m, placedOrder: updatedOrder } : m,
            ),
          );
          void refreshCart();
        }
        return;
      }

      if (evt.event === "error") {
        setChatError(`${evt.data.code}: ${evt.data.message}`);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantTempId
              ? { ...m, isStreaming: false, error: evt.data.message }
              : m,
          ),
        );
        return;
      }

      if (evt.event === "done") {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantTempId
              ? { ...m, id: evt.data.assistantMessageId, isStreaming: false }
              : m,
          ),
        );
        void refreshConversations();
      }
    };

    try {
      await streamGenieChat({
        token,
        message,
        conversationId: activeConversationId ?? undefined,
        signal: controller.signal,
        onEvent: handleSseEvent,
      });
    } catch (err) {
      if (!controller.signal.aborted) {
        const msg =
          err instanceof Error
            ? err.message
            : "Streaming connection failed.";
        setChatError(msg);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantTempId
              ? { ...m, isStreaming: false, error: msg }
              : m,
          ),
        );
      }
    } finally {
      abortRef.current = null;
      setIsStreaming(false);
      setMessages((prev) =>
        prev.map((m) =>
          m.isStreaming ? { ...m, isStreaming: false } : m,
        ),
      );
    }
  };

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendMessage(input);
  };

  const handleStopStream = () => {
    abortRef.current?.abort();
    setIsStreaming(false);
  };

  const handleUpdateCartQuantity = async (dishId: string, quantity: number) => {
    setBusyDishId(dishId);
    setCartError(null);
    try {
      const updated = await updateCartItem(token, dishId, quantity);
      setCart(updated);
    } catch (err) {
      setCartError(
        err instanceof Error ? err.message : "Failed to update cart item.",
      );
    } finally {
      setBusyDishId(null);
    }
  };

  const handleClearCart = async () => {
    setCartError(null);
    try {
      const updated = await clearCart(token);
      setCart(updated);
    } catch (err) {
      setCartError(err instanceof Error ? err.message : "Failed to clear cart.");
    }
  };

  const handlePreviewFromCart = async () => {
    setPreviewBusy(true);
    setCartError(null);
    try {
      const preview = await createOrderPreview(token);
      setActiveTab("chat");
      setMobileCartOpen(false);
      setMessages((prev) => [
        ...prev,
        {
          id: `preview-${preview.confirmationId}`,
          role: "assistant",
          content:
            "Here is your order preview. Please review all details and explicitly approve below before placing.",
          toolTraces: [],
          preview,
          createdAt: new Date().toISOString(),
        },
      ]);
    } catch (err) {
      setCartError(
        err instanceof Error ? err.message : "Failed to create order preview.",
      );
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleOrderPlaced = (order: Order) => {
    setOrders((prev) => [order, ...prev.filter((o) => o.orderId !== order.orderId)]);
    void refreshCart();
  };

  const handleOrderUpdated = (order: Order) => {
    setOrders((prev) =>
      prev.map((o) => (o.orderId === order.orderId ? order : o)),
    );
  };

  const handleTrackOrder = (orderId: string) => {
    setHighlightedOrderId(orderId);
    setActiveTab("orders");
    void refreshOrders();
  };

  const sidebarContent = (
    <div className="flex flex-col h-full bg-stone-900 text-stone-100">
      <div className="px-4 py-4 border-b border-stone-800 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-[#f0551d] flex items-center justify-center">
            <Sparkles className="w-4 h-4 text-white" aria-hidden="true" />
          </div>
          <div>
            <p className="font-bold text-sm leading-tight">Twiggy Genie</p>
            <p className="text-[11px] text-stone-400">MCP Food Ordering</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileSidebarOpen(false)}
          aria-label="Close sidebar"
          className="lg:hidden p-1.5 text-stone-400 hover:text-white"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Active user profile summary */}
      <div className="px-4 py-3 border-b border-stone-800 space-y-2 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-white truncate">{user.city}</span>
          <span className="rounded-full bg-emerald-500/20 text-emerald-300 px-2 py-0.5 uppercase font-semibold text-[10px]">
            {user.diet}
          </span>
        </div>
        <div className="flex flex-wrap gap-1">
          {user.allergens.length > 0 ? (
            user.allergens.map((a) => (
              <span
                key={a}
                className="rounded-full bg-rose-500/20 text-rose-200 px-2 py-0.5 text-[10px] capitalize"
              >
                no {a.replace("_", " ")}
              </span>
            ))
          ) : (
            <span className="text-stone-400 text-[11px]">No allergens excluded</span>
          )}
          {user.budget !== null && (
            <span className="rounded-full bg-amber-500/20 text-amber-200 px-2 py-0.5 text-[10px]">
              Budget ₹{user.budget}
            </span>
          )}
        </div>
      </div>

      {/* Primary actions */}
      <div className="p-3 space-y-1.5 border-b border-stone-800">
        <button
          type="button"
          onClick={handleNewChat}
          disabled={isStreaming}
          className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#f0551d] px-3 py-2 text-xs font-semibold text-white hover:bg-[#d9430f] disabled:opacity-50 cursor-pointer"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          New Chat
        </button>

        <div className="grid grid-cols-2 gap-1.5 pt-1">
          <button
            type="button"
            onClick={() => {
              setActiveTab("chat");
              setMobileSidebarOpen(false);
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium cursor-pointer ${
              activeTab === "chat"
                ? "bg-stone-800 text-white"
                : "text-stone-400 hover:text-white"
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
            Chat
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab("orders");
              setMobileSidebarOpen(false);
              void refreshOrders();
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium cursor-pointer ${
              activeTab === "orders"
                ? "bg-stone-800 text-white"
                : "text-stone-400 hover:text-white"
            }`}
          >
            <Package className="w-3.5 h-3.5" aria-hidden="true" />
            Orders ({orders.length})
          </button>
        </div>
      </div>

      {/* Conversation list */}
      <div className="flex-1 overflow-y-auto scrollbar-thin p-2 space-y-1">
        <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-stone-500">
          Conversations
        </p>
        {conversations.length === 0 ? (
          <p className="px-2 py-3 text-xs text-stone-500">
            No conversations yet.
          </p>
        ) : (
          conversations.map((conv) => {
            const active = conv.id === activeConversationId && activeTab === "chat";
            return (
              <div
                key={conv.id}
                className={`group flex items-center justify-between gap-1 rounded-xl px-2.5 py-2 text-xs transition-colors ${
                  active ? "bg-stone-800 text-white" : "text-stone-300 hover:bg-stone-800/60"
                }`}
              >
                <button
                  type="button"
                  onClick={() => handleSelectConversation(conv.id)}
                  className="flex-1 text-left truncate cursor-pointer"
                >
                  {conv.title}
                </button>
                <button
                  type="button"
                  aria-label={`Delete conversation ${conv.title}`}
                  onClick={() => handleDeleteConversation(conv.id)}
                  className="opacity-60 hover:opacity-100 p-1 text-stone-400 hover:text-rose-400 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            );
          })
        )}
      </div>

      <div className="p-3 border-t border-stone-800 space-y-2">
        {discoveredTools.length > 0 && (
          <p className="px-1 text-[10px] text-stone-500">
            MCP connected • {discoveredTools.length} tools discovered
          </p>
        )}
        <button
          type="button"
          onClick={onSignOut}
          className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-stone-700 px-3 py-2 text-xs font-medium text-stone-300 hover:bg-stone-800 hover:text-white cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
          Switch Profile / Sign Out
        </button>
      </div>
    </div>
  );

  return (
    <div className="h-screen flex overflow-hidden bg-[#faf8f5]">
      {/* Desktop Left Sidebar */}
      <div className="hidden lg:block w-64 shrink-0 h-full">{sidebarContent}</div>

      {/* Mobile Sidebar Drawer */}
      {mobileSidebarOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="w-72 max-w-[85vw] h-full shadow-xl">{sidebarContent}</div>
          <button
            type="button"
            aria-label="Dismiss sidebar"
            className="flex-1 bg-black/40"
            onClick={() => setMobileSidebarOpen(false)}
          />
        </div>
      )}

      {/* Center Column */}
      <div className="flex-1 flex flex-col min-w-0 h-full">
        {/* Top bar */}
        <header className="h-14 shrink-0 bg-white border-b border-stone-200 px-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open menu"
              className="lg:hidden p-2 -ml-2 rounded-lg text-stone-600 hover:bg-stone-100"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="font-semibold text-sm sm:text-base text-stone-900 truncate">
              {activeTab === "chat" ? "Genie Assistant" : "Order Tracking"}
            </h1>
            {activeTab === "chat" && (
              <span className="hidden sm:inline-flex items-center rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-600">
                {user.city} • {user.diet}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => setMobileCartOpen(true)}
            aria-label="Open shopping cart"
            className="xl:hidden inline-flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 hover:bg-stone-50"
          >
            <ShoppingBag className="w-4 h-4 text-[#f0551d]" aria-hidden="true" />
            <span>{cart?.itemCount ?? 0}</span>
          </button>
        </header>

        {activeTab === "orders" ? (
          <OrdersPanel
            token={token}
            orders={orders}
            loading={ordersLoading}
            error={ordersError}
            highlightedOrderId={highlightedOrderId}
            onRefresh={() => void refreshOrders()}
            onOrderUpdated={handleOrderUpdated}
          />
        ) : (
          <>
            {/* Chat messages */}
            <div className="flex-1 overflow-y-auto scrollbar-thin px-4 py-6">
              <div className="max-w-3xl mx-auto space-y-5">
                {messages.length === 0 && (
                  <div className="py-10 text-center space-y-6">
                    <div className="mx-auto w-14 h-14 rounded-2xl bg-[#fff4ee] flex items-center justify-center">
                      <Sparkles className="w-7 h-7 text-[#f0551d]" aria-hidden="true" />
                    </div>
                    <div className="space-y-2">
                      <h2 className="text-2xl font-bold text-stone-900">
                        What are you craving today?
                      </h2>
                      <p className="text-sm text-stone-600 max-w-md mx-auto">
                        I use Twiggy&apos;s MCP tools with strict backend enforcement
                        for your <strong>{user.diet}</strong> diet
                        {user.allergens.length > 0
                          ? ` and ${user.allergens.join(", ")} exclusions`
                          : ""}
                        . Every order requires your explicit approval.
                      </p>
                    </div>
                    <div className="flex flex-wrap justify-center gap-2 max-w-xl mx-auto">
                      {buildQuickPrompts(user).map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => void sendMessage(prompt)}
                          className="rounded-full border border-stone-200 bg-white px-4 py-2 text-xs font-medium text-stone-700 hover:border-[#f0551d] hover:text-[#d9430f] transition-colors cursor-pointer"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex ${
                      msg.role === "user" ? "justify-end" : "justify-start"
                    }`}
                  >
                    {msg.role === "user" ? (
                      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-stone-900 text-white px-4 py-3 text-sm whitespace-pre-wrap shadow-xs">
                        {msg.content}
                      </div>
                    ) : (
                      <div className="w-full max-w-[95%] flex items-start gap-3">
                        <div className="w-8 h-8 rounded-xl bg-[#fff4ee] border border-[#ffc8ad] flex items-center justify-center shrink-0 mt-0.5">
                          <Sparkles
                            className="w-4 h-4 text-[#f0551d]"
                            aria-hidden="true"
                          />
                        </div>
                        <div className="flex-1 min-w-0 rounded-2xl rounded-tl-md bg-white border border-stone-200 px-4 py-3 shadow-xs">
                          {msg.content ? (
                            <p className="text-sm text-stone-800 whitespace-pre-wrap leading-relaxed">
                              {msg.content}
                              {msg.isStreaming && (
                                <span
                                  className="inline-block w-1.5 h-4 ml-1 bg-[#f0551d] align-middle animate-pulse"
                                  aria-hidden="true"
                                />
                              )}
                            </p>
                          ) : msg.isStreaming ? (
                            <p className="text-xs text-stone-500 animate-pulse">
                              Genie is thinking and checking tools…
                            </p>
                          ) : null}

                          {msg.error && (
                            <div
                              role="alert"
                              className="mt-2 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
                            >
                              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                              <span>{msg.error}</span>
                            </div>
                          )}

                          <ToolTraceCard traces={msg.toolTraces} />

                          {msg.preview && (
                            <OrderPreviewCard
                              token={token}
                              preview={msg.preview}
                              placedOrder={msg.placedOrder}
                              onOrderPlaced={handleOrderPlaced}
                              onTrackOrder={handleTrackOrder}
                            />
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ))}

                <div ref={messagesEndRef} />
              </div>
            </div>

            {/* Composer */}
            <div className="shrink-0 border-t border-stone-200 bg-white p-3 sm:p-4">
              <div className="max-w-3xl mx-auto space-y-2">
                {chatError && (
                  <div
                    role="alert"
                    className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      {chatError}
                    </span>
                    <button
                      type="button"
                      onClick={() => setChatError(null)}
                      aria-label="Dismiss error"
                      className="text-rose-600 hover:text-rose-900 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <form
                  onSubmit={handleFormSubmit}
                  className="flex items-end gap-2 rounded-2xl border border-stone-300 bg-[#faf8f5] px-3 py-2 focus-within:border-[#f0551d] focus-within:ring-2 focus-within:ring-[#f0551d]/15"
                >
                  <label htmlFor="chat-input" className="sr-only">
                    Message Twiggy Genie
                  </label>
                  <textarea
                    id="chat-input"
                    rows={1}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void sendMessage(input);
                      }
                    }}
                    placeholder="Ask Genie for dishes, spicy level, budget, or order tracking…"
                    disabled={isStreaming}
                    className="flex-1 resize-none bg-transparent text-sm text-stone-900 placeholder:text-stone-400 focus:outline-none py-1.5 max-h-32"
                  />
                  {isStreaming ? (
                    <button
                      type="button"
                      onClick={handleStopStream}
                      aria-label="Stop response"
                      className="inline-flex items-center justify-center rounded-xl bg-stone-800 p-2.5 text-white hover:bg-stone-900 cursor-pointer shrink-0"
                    >
                      <Square className="w-4 h-4 fill-current" aria-hidden="true" />
                    </button>
                  ) : (
                    <button
                      type="submit"
                      disabled={!input.trim()}
                      aria-label="Send message"
                      className="inline-flex items-center justify-center rounded-xl bg-[#f0551d] p-2.5 text-white hover:bg-[#d9430f] disabled:opacity-40 cursor-pointer shrink-0"
                    >
                      <Send className="w-4 h-4" aria-hidden="true" />
                    </button>
                  )}
                </form>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Desktop Right Cart Panel */}
      <div className="hidden xl:block w-80 shrink-0 h-full">
        <CartPanel
          cart={cart}
          loading={cartLoading}
          error={cartError}
          busyDishId={busyDishId}
          previewBusy={previewBusy}
          onRefresh={() => void refreshCart()}
          onUpdateQuantity={(d, q) => void handleUpdateCartQuantity(d, q)}
          onClearCart={() => void handleClearCart()}
          onPreviewOrder={() => void handlePreviewFromCart()}
        />
      </div>

      {/* Mobile Cart Drawer */}
      {mobileCartOpen && (
        <div className="fixed inset-0 z-40 xl:hidden flex justify-end">
          <button
            type="button"
            aria-label="Dismiss cart"
            className="flex-1 bg-black/40"
            onClick={() => setMobileCartOpen(false)}
          />
          <div className="w-80 max-w-[90vw] h-full shadow-xl flex flex-col bg-white">
            <div className="flex justify-end px-2 pt-2 bg-white">
              <button
                type="button"
                aria-label="Close cart"
                onClick={() => setMobileCartOpen(false)}
                className="p-1.5 text-stone-500 hover:text-stone-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0">
              <CartPanel
                cart={cart}
                loading={cartLoading}
                error={cartError}
                busyDishId={busyDishId}
                previewBusy={previewBusy}
                onRefresh={() => void refreshCart()}
                onUpdateQuantity={(d, q) => void handleUpdateCartQuantity(d, q)}
                onClearCart={() => void handleClearCart()}
                onPreviewOrder={() => void handlePreviewFromCart()}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
