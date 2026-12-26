import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  LogOut,
  MapPin,
  Mic,
  MicOff,
  Minus,
  Plus,
  Send,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Trash2,
  User,
  Users,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import type {
  CartItem,
  DietType,
  GroupOrder,
  Order,
  OrderStatus,
  PublicUserProfile,
  ToolTraceEntry,
} from '../shared/types';

interface CartState {
  restaurantId: string | null;
  restaurantName: string | null;
  items: CartItem[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  etaMinutes: number;
  requiresHighValueConfirmation: boolean;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolTraces?: ToolTraceEntry[];
  streaming?: boolean;
}

const ORDER_STEPS: OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

const QUICK_PROMPTS = [
  'Order something spicy under ₹300 that arrives in 30 minutes',
  'Kuch spicy veg mangwao under 300',
  'Repeat my usual order',
  'I am hungry, suggest dinner',
];

export default function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('twiggy_token'));
  const [user, setUser] = useState<PublicUserProfile | null>(null);
  const [cart, setCart] = useState<CartState | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [activeOrder, setActiveOrder] = useState<Order | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content:
        "Namaste! I'm **Genie**, your Twiggy AI food assistant. Tell me what you're craving (in English or Hinglish), and I'll check menus, enforce your diet & allergen guardrails, and preview your cart before ordering.",
    },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [sessionId] = useState(() => `web_${Math.random().toString(36).slice(2, 10)}`);

  // Voice (Bonus)
  const [listening, setListening] = useState(false);
  const [voiceOut, setVoiceOut] = useState(false);

  // Modals
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [groupOrder, setGroupOrder] = useState<GroupOrder | null>(null);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<string | null>(null);

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const apiFetch = async (url: string, opts: RequestInit = {}, authToken = token) => {
    const res = await fetch(url, {
      ...opts,
      headers: {
        'Content-Type': 'application/json',
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        ...(opts.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.message || data.error || `HTTP ${res.status}`);
    }
    return data;
  };

  const loadWorkspace = async (authToken: string) => {
    const [profRes, cartRes, ordersRes] = await Promise.all([
      apiFetch('/api/profile', {}, authToken),
      apiFetch('/api/cart', {}, authToken),
      apiFetch('/api/orders', {}, authToken),
    ]);
    setUser(profRes.user);
    setCart(cartRes);
    setOrders(ordersRes.orders || []);
    const live = (ordersRes.orders || []).find(
      (o: Order) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED'
    );
    if (live) setActiveOrder(live);
  };

  // Auto-login demo account on first visit
  useEffect(() => {
    (async () => {
      if (token) {
        try {
          await loadWorkspace(token);
          return;
        } catch {
          localStorage.removeItem('twiggy_token');
          setToken(null);
        }
      }
      try {
        const res = await apiFetch(
          '/api/auth/login',
          {
            method: 'POST',
            body: JSON.stringify({ email: 'demo@twiggy.in', password: 'twiggy123' }),
          },
          null
        );
        localStorage.setItem('twiggy_token', res.token);
        setToken(res.token);
        await loadWorkspace(res.token);
      } catch {
        setShowAuthModal(true);
      }
    })();
  }, []);

  // Check ?group=GRP_... in URL
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const grpId = params.get('group');
    if (grpId) {
      fetch(`/api/group-orders/${grpId}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((g) => g && setGroupOrder(g))
        .catch(() => {});
    }
  }, []);

  // Live SSE order tracking (G3)
  useEffect(() => {
    if (!activeOrder || !token) return;
    if (activeOrder.status === 'DELIVERED' || activeOrder.status === 'CANCELLED') return;

    eventSourceRef.current?.close();
    const es = new EventSource(
      `/api/orders/${activeOrder.id}/stream?token=${encodeURIComponent(token)}`
    );
    eventSourceRef.current = es;

    es.addEventListener('status', (ev) => {
      try {
        const updated: Order = JSON.parse((ev as MessageEvent).data);
        setActiveOrder(updated);
        setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
        if (updated.status === 'DELIVERED' || updated.status === 'CANCELLED') {
          es.close();
        }
      } catch {
        // ignore parse errors
      }
    });

    return () => {
      es.close();
    };
  }, [activeOrder?.id, token]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || !token || sending) return;

    if (!textOverride) setInput('');
    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: text,
    };
    const assistantId = `a_${Date.now()}`;
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      toolTraces: [],
      streaming: true,
    };

    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setSending(true);

    try {
      const resp = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: text, sessionId }),
      });

      if (!resp.ok || !resp.body) {
        throw new Error(`Chat failed (${resp.status})`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finalReply = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const parts = buffer.split('\n\n');
        buffer = parts.pop() || '';

        for (const block of parts) {
          const eventLine = block.match(/^event:\s*(.+)$/m)?.[1]?.trim();
          const dataLine = block.match(/^data:\s*(.+)$/m)?.[1];
          if (!eventLine || !dataLine) continue;

          const payload = JSON.parse(dataLine);
          if (eventLine === 'tool_trace') {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, toolTraces: [...(m.toolTraces || []), payload] }
                  : m
              )
            );
          } else if (eventLine === 'token') {
            finalReply += payload.chunk;
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, content: finalReply } : m))
            );
          } else if (eventLine === 'cart') {
            setCart(payload);
          } else if (eventLine === 'done') {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, content: payload.reply, streaming: false }
                  : m
              )
            );
            if (payload.activeOrderId) {
              const ord = await apiFetch(`/api/orders/${payload.activeOrderId}`);
              setActiveOrder(ord);
              setOrders((prev) => [ord, ...prev.filter((o) => o.id !== ord.id)]);
            }
            if (voiceOut && 'speechSynthesis' in window) {
              const utter = new SpeechSynthesisUtterance(payload.reply.replace(/\*\*/g, ''));
              window.speechSynthesis.speak(utter);
            }
          }
        }
      }
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content: `Sorry, something went wrong: ${err instanceof Error ? err.message : String(err)}`,
                streaming: false,
              }
            : m
        )
      );
    } finally {
      setSending(false);
    }
  };

  const toggleVoiceInput = () => {
    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      notify('Speech recognition is not supported in this browser.');
      return;
    }
    if (listening) {
      setListening(false);
      return;
    }
    const recognition = new SpeechRec();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    setListening(true);
    recognition.onresult = (event: any) => {
      const transcript = event.results[0][0].transcript;
      setListening(false);
      sendMessage(transcript);
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    recognition.start();
  };

  const updateCartQty = async (dishId: string, quantity: number) => {
    try {
      const updated = await apiFetch(`/api/cart/items/${dishId}`, {
        method: 'PATCH',
        body: JSON.stringify({ quantity }),
      });
      setCart(updated);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Cart update failed');
    }
  };

  const handleCheckoutFromPanel = async () => {
    if (!cart || cart.items.length === 0) return;
    if (cart.requiresHighValueConfirmation) {
      sendMessage('view cart');
      notify('High-value order (>₹2,000): please confirm in chat');
      return;
    }
    try {
      const preview = await apiFetch('/api/orders/preview', { method: 'POST' });
      const order = await apiFetch('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ confirmationId: preview.confirmationId }),
      });
      setActiveOrder(order);
      setOrders((prev) => [order, ...prev]);
      setCart(await apiFetch('/api/cart'));
      notify(`Order ${order.id} placed!`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Order failed');
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    try {
      const cancelled = await apiFetch(`/api/orders/${orderId}/cancel`, { method: 'POST' });
      setActiveOrder(cancelled);
      setOrders((prev) => prev.map((o) => (o.id === cancelled.id ? cancelled : o)));
      notify(`Order ${orderId} cancelled`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Cancel failed');
    }
  };

  const handleCreateGroupOrder = async () => {
    try {
      const grp = await apiFetch('/api/group-orders', {
        method: 'POST',
        body: JSON.stringify({ restaurantId: cart?.restaurantId }),
      });
      setGroupOrder(grp);
      const url = `${window.location.origin}/?group=${grp.id}`;
      navigator.clipboard?.writeText(url).catch(() => {});
      notify(`Group order link copied! (${grp.id})`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to create group order');
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Navbar */}
      <header className="border-b border-slate-800 bg-slate-900/80 backdrop-blur px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-orange-500 to-rose-500 flex items-center justify-center font-bold text-white shadow-lg shadow-orange-500/20">
            T
          </div>
          <div>
            <h1 className="font-semibold text-base tracking-tight flex items-center gap-2">
              Twiggy <span className="text-orange-400">Genie</span>
              <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 flex items-center gap-1">
                <ShieldCheck className="w-3 h-3" /> Guardrails Active
              </span>
            </h1>
            <p className="text-xs text-slate-400">MCP-powered AI food ordering</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {user && (
            <button
              onClick={() => setShowProfileModal(true)}
              className="flex items-center gap-2 text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 px-3 py-1.5 rounded-lg transition"
            >
              <MapPin className="w-3.5 h-3.5 text-orange-400" />
              <span>{user.city}</span>
              <span className="text-slate-500">|</span>
              <span className="uppercase font-medium text-emerald-300">{user.diet}</span>
              {user.allergens.length > 0 && (
                <span className="text-rose-300">no {user.allergens.join(', ')}</span>
              )}
            </button>
          )}
          <button
            onClick={handleCreateGroupOrder}
            className="flex items-center gap-1.5 text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 px-3 py-1.5 rounded-lg transition"
            title="Start a shared group order"
          >
            <Users className="w-3.5 h-3.5 text-sky-400" /> Group Order
          </button>
          <button
            onClick={() => setVoiceOut((v) => !v)}
            className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700"
            title={voiceOut ? 'Mute voice replies' : 'Speak replies aloud'}
          >
            {voiceOut ? <Volume2 className="w-4 h-4 text-orange-400" /> : <VolumeX className="w-4 h-4 text-slate-400" />}
          </button>
          {user ? (
            <button
              onClick={() => {
                localStorage.removeItem('twiggy_token');
                setToken(null);
                setUser(null);
                setShowAuthModal(true);
              }}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300"
              title="Switch account"
            >
              <LogOut className="w-4 h-4" />
            </button>
          ) : (
            <button
              onClick={() => setShowAuthModal(true)}
              className="text-xs bg-orange-500 hover:bg-orange-600 text-white px-3 py-1.5 rounded-lg font-medium"
            >
              Sign In
            </button>
          )}
        </div>
      </header>

      {toast && (
        <div className="fixed top-16 right-4 z-50 bg-slate-800 border border-orange-500/40 text-slate-100 px-4 py-2.5 rounded-xl shadow-xl text-sm">
          {toast}
        </div>
      )}

      {/* Main 2-column layout */}
      <main className="flex-1 max-w-7xl w-full mx-auto grid grid-cols-1 lg:grid-cols-12 gap-4 p-4">
        {/* Left: Genie Streaming Chat */}
        <section className="lg:col-span-8 flex flex-col bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden h-[calc(100vh-6.5rem)]">
          <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between bg-slate-900/60">
            <div className="flex items-center gap-2 text-sm font-medium">
              <Sparkles className="w-4 h-4 text-orange-400" />
              Genie Assistant
            </div>
            <div className="flex gap-1.5 flex-wrap">
              {QUICK_PROMPTS.map((qp) => (
                <button
                  key={qp}
                  onClick={() => sendMessage(qp)}
                  disabled={sending}
                  className="text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-300 px-2.5 py-1 rounded-full border border-slate-700 transition truncate max-w-[200px]"
                >
                  {qp}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                {msg.toolTraces && msg.toolTraces.length > 0 && (
                  <div className="mb-1.5 max-w-[85%] w-full space-y-1">
                    {msg.toolTraces.map((tc) => {
                      const expanded = Boolean(expandedTraces[tc.id]);
                      return (
                        <div
                          key={tc.id}
                          className="text-xs bg-slate-950/90 border border-slate-800 rounded-lg px-2.5 py-1.5"
                        >
                          <button
                            onClick={() =>
                              setExpandedTraces((p) => ({ ...p, [tc.id]: !p[tc.id] }))
                            }
                            className="w-full flex items-center justify-between gap-2 text-left"
                          >
                            <span className="flex items-center gap-1.5 font-mono text-sky-300">
                              <Wrench className="w-3 h-3" />
                              {tc.tool}
                              {tc.error ? (
                                <span className="text-rose-400 font-sans">(blocked)</span>
                              ) : (
                                <span className="text-emerald-400 font-sans">ok</span>
                              )}
                            </span>
                            <span className="flex items-center gap-1 text-slate-500">
                              {tc.durationMs}ms
                              {expanded ? (
                                <ChevronDown className="w-3 h-3" />
                              ) : (
                                <ChevronRight className="w-3 h-3" />
                              )}
                            </span>
                          </button>
                          {expanded && (
                            <pre className="mt-1.5 text-[11px] text-slate-300 overflow-x-auto bg-slate-900 p-2 rounded">
                              {JSON.stringify(
                                { args: tc.args, result: tc.result, error: tc.error },
                                null,
                                2
                              )}
                            </pre>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-orange-500 text-white rounded-br-sm'
                      : 'bg-slate-800 text-slate-100 rounded-bl-sm border border-slate-700/70'
                  }`}
                >
                  {msg.content || (msg.streaming ? 'Thinking...' : '')}
                </div>
              </div>
            ))}
            <div ref={chatEndRef} />
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage();
            }}
            className="p-3 border-t border-slate-800 bg-slate-900 flex items-center gap-2"
          >
            <button
              type="button"
              onClick={toggleVoiceInput}
              className={`p-2.5 rounded-xl border transition ${
                listening
                  ? 'bg-rose-500/20 border-rose-500 text-rose-300 animate-pulse'
                  : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
              }`}
              title="Voice order"
            >
              {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder='Try "order spicy veg under 300 in 30 mins" or "yes"'
              className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:border-orange-500"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="bg-orange-500 hover:bg-orange-600 disabled:opacity-40 text-white px-4 py-2.5 rounded-xl font-medium text-sm flex items-center gap-1.5 transition"
            >
              <Send className="w-4 h-4" /> Send
            </button>
          </form>
        </section>

        {/* Right: Live Cart + Live Order Tracking */}
        <aside className="lg:col-span-4 flex flex-col gap-4 h-[calc(100vh-6.5rem)] overflow-y-auto">
          {/* Live Cart Panel */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-semibold text-sm flex items-center gap-2">
                <ShoppingBag className="w-4 h-4 text-orange-400" /> Live Cart
              </h2>
              {cart && cart.items.length > 0 && (
                <button
                  onClick={async () => {
                    setCart(await apiFetch('/api/cart', { method: 'DELETE' }));
                  }}
                  className="text-xs text-slate-400 hover:text-rose-400 flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Clear
                </button>
              )}
            </div>

            {!cart || cart.items.length === 0 ? (
              <p className="text-xs text-slate-400 py-4 text-center">
                Your cart is empty. Ask Genie to find dishes!
              </p>
            ) : (
              <div className="space-y-3">
                <div className="text-xs font-medium text-orange-300 flex items-center justify-between">
                  <span>{cart.restaurantName}</span>
                  <span className="flex items-center gap-1 text-slate-400">
                    <Clock className="w-3 h-3" /> ~{cart.etaMinutes}m
                  </span>
                </div>

                <div className="space-y-2">
                  {cart.items.map((item) => (
                    <div
                      key={item.dishId}
                      className="flex items-center justify-between bg-slate-950/70 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                    >
                      <div className="pr-2">
                        <div className="font-medium text-slate-100">{item.name}</div>
                        <div className="text-slate-400">₹{item.price} each</div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => updateCartQty(item.dishId, item.quantity - 1)}
                          className="p-1 rounded bg-slate-800 hover:bg-slate-700"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="w-5 text-center font-medium">{item.quantity}</span>
                        <button
                          onClick={() => updateCartQty(item.dishId, item.quantity + 1)}
                          className="p-1 rounded bg-slate-800 hover:bg-slate-700"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="border-t border-slate-800 pt-2.5 space-y-1 text-xs">
                  <div className="flex justify-between text-slate-400">
                    <span>Subtotal</span>
                    <span>₹{cart.subtotal}</span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>Delivery Fee</span>
                    <span>{cart.deliveryFee === 0 ? 'FREE' : `₹${cart.deliveryFee}`}</span>
                  </div>
                  <div className="flex justify-between font-semibold text-sm text-white pt-1">
                    <span>Total</span>
                    <span>₹{cart.total}</span>
                  </div>
                </div>

                {cart.requiresHighValueConfirmation && (
                  <div className="text-[11px] bg-amber-500/10 border border-amber-500/30 text-amber-300 rounded-lg p-2">
                    Total exceeds ₹2,000. Genie requires extra confirmation before placing.
                  </div>
                )}

                <button
                  onClick={handleCheckoutFromPanel}
                  className="w-full bg-orange-500 hover:bg-orange-600 text-white font-medium text-xs py-2.5 rounded-xl transition"
                >
                  Place Order Now
                </button>
              </div>
            )}
          </div>

          {/* Live Order Tracker (G3) */}
          {activeOrder && (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-semibold text-sm flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                    Order {activeOrder.id}
                  </h2>
                  <p className="text-xs text-slate-400">{activeOrder.restaurantName}</p>
                </div>
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-orange-500/20 text-orange-300">
                  {activeOrder.status}
                </span>
              </div>

              {activeOrder.status !== 'CANCELLED' ? (
                <div className="space-y-1.5">
                  {ORDER_STEPS.map((st) => {
                    const currentIdx = ORDER_STEPS.indexOf(activeOrder.status);
                    const stepIdx = ORDER_STEPS.indexOf(st);
                    const done = stepIdx <= currentIdx;
                    return (
                      <div key={st} className="flex items-center gap-2 text-xs">
                        <span
                          className={`w-2.5 h-2.5 rounded-full ${
                            done ? 'bg-emerald-400' : 'bg-slate-700'
                          }`}
                        />
                        <span className={done ? 'text-slate-100 font-medium' : 'text-slate-500'}>
                          {st.replace(/_/g, ' ')}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-rose-400">This order was cancelled.</p>
              )}

              {['PLACED', 'ACCEPTED'].includes(activeOrder.status) && (
                <button
                  onClick={() => handleCancelOrder(activeOrder.id)}
                  className="w-full text-xs border border-rose-500/40 text-rose-300 hover:bg-rose-500/10 py-1.5 rounded-lg"
                >
                  Cancel Order
                </button>
              )}
            </div>
          )}

          {/* Group Order Banner */}
          {groupOrder && (
            <div className="bg-slate-900 border border-sky-500/30 rounded-2xl p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between font-semibold text-sky-300">
                <span>Group Order {groupOrder.id}</span>
                <button onClick={() => setGroupOrder(null)}>
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <p className="text-slate-400">
                Share link: <code className="text-sky-300">/?group={groupOrder.id}</code>
              </p>
              <div className="text-slate-300">
                {groupOrder.items.length} item(s) added by friends.
              </div>
            </div>
          )}

          {/* Recent Orders */}
          {orders.length > 0 && (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
              <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                Order History
              </h3>
              {orders.slice(0, 4).map((o) => (
                <button
                  key={o.id}
                  onClick={() => setActiveOrder(o)}
                  className="w-full text-left flex items-center justify-between text-xs bg-slate-950/60 hover:bg-slate-800/60 px-3 py-2 rounded-lg border border-slate-800"
                >
                  <div>
                    <div className="font-medium text-slate-200">{o.restaurantName}</div>
                    <div className="text-slate-500">{o.id} • ₹{o.total}</div>
                  </div>
                  <span className="text-[10px] text-slate-300">{o.status}</span>
                </button>
              ))}
            </div>
          )}
        </aside>
      </main>

      {/* Profile Modal */}
      {showProfileModal && user && (
        <ProfileModal
          user={user}
          onClose={() => setShowProfileModal(false)}
          onSave={async (updates) => {
            const res = await apiFetch('/api/profile', {
              method: 'PUT',
              body: JSON.stringify(updates),
            });
            setUser(res.user);
            setShowProfileModal(false);
            notify('Profile guardrails updated');
          }}
        />
      )}

      {/* Auth Modal */}
      {showAuthModal && (
        <AuthModal
          mode={authMode}
          setMode={setAuthMode}
          onClose={() => setShowAuthModal(false)}
          onAuth={async (payload) => {
            const endpoint = authMode === 'login' ? '/api/auth/login' : '/api/auth/signup';
            const res = await apiFetch(
              endpoint,
              { method: 'POST', body: JSON.stringify(payload) },
              null
            );
            localStorage.setItem('twiggy_token', res.token);
            setToken(res.token);
            await loadWorkspace(res.token);
            setShowAuthModal(false);
          }}
        />
      )}
    </div>
  );
}

function ProfileModal({
  user,
  onClose,
  onSave,
}: {
  user: PublicUserProfile;
  onClose: () => void;
  onSave: (u: Partial<PublicUserProfile>) => Promise<void>;
}) {
  const [city, setCity] = useState(user.city);
  const [diet, setDiet] = useState<DietType>(user.diet);
  const [allergens, setAllergens] = useState(user.allergens.join(', '));
  const [budget, setBudget] = useState(String(user.budget));

  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold flex items-center gap-2">
            <User className="w-4 h-4 text-orange-400" /> Profile & Guardrails
          </h3>
          <button onClick={onClose}>
            <X className="w-4 h-4 text-slate-400" />
          </button>
        </div>

        <div className="space-y-3 text-sm">
          <label className="block">
            <span className="text-xs text-slate-400">City</span>
            <select
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="mt-1 w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2"
            >
              {['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="text-xs text-slate-400">Diet</span>
            <select
              value={diet}
              onChange={(e) => setDiet(e.target.value as DietType)}
              className="mt-1 w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2"
            >
              <option value="veg">Vegetarian</option>
              <option value="jain">Jain</option>
              <option value="eggetarian">Eggetarian</option>
              <option value="nonveg">Non-Veg</option>
            </select>
          </label>

          <label className="block">
            <span className="text-xs text-slate-400">Allergens (comma-separated)</span>
            <input
              value={allergens}
              onChange={(e) => setAllergens(e.target.value)}
              placeholder="peanuts, dairy, shellfish"
              className="mt-1 w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2"
            />
          </label>

          <label className="block">
            <span className="text-xs text-slate-400">Default Budget (₹)</span>
            <input
              type="number"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              className="mt-1 w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2"
            />
          </label>
        </div>

        <button
          onClick={() =>
            onSave({
              city,
              diet,
              allergens: allergens
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
              budget: Number(budget) || 500,
            })
          }
          className="w-full bg-orange-500 hover:bg-orange-600 text-white py-2 rounded-xl text-sm font-medium"
        >
          Save Profile
        </button>
      </div>
    </div>
  );
}

function AuthModal({
  mode,
  setMode,
  onClose,
  onAuth,
}: {
  mode: 'login' | 'signup';
  setMode: (m: 'login' | 'signup') => void;
  onClose: () => void;
  onAuth: (payload: Record<string, unknown>) => Promise<void>;
}) {
  const [email, setEmail] = useState('demo@twiggy.in');
  const [password, setPassword] = useState('twiggy123');
  const [name, setName] = useState('');
  const [city, setCity] = useState('Bengaluru');
  const [diet, setDiet] = useState<DietType>('veg');
  const [err, setErr] = useState('');

  return (
    <div className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-sm w-full p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">{mode === 'login' ? 'Sign In' : 'Create Account'}</h3>
          <button onClick={onClose}>
            <X className="w-4 h-4 text-slate-400" />
          </button>
        </div>

        {err && <p className="text-xs text-rose-400">{err}</p>}

        <div className="space-y-3 text-sm">
          {mode === 'signup' && (
            <>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name"
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2"
              />
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-2"
                >
                  {['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'].map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <select
                  value={diet}
                  onChange={(e) => setDiet(e.target.value as DietType)}
                  className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-2"
                >
                  <option value="veg">Veg</option>
                  <option value="jain">Jain</option>
                  <option value="eggetarian">Eggetarian</option>
                  <option value="nonveg">Non-Veg</option>
                </select>
              </div>
            </>
          )}
          <input
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email"
            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2"
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2"
          />
        </div>

        <button
          onClick={async () => {
            try {
              setErr('');
              await onAuth(
                mode === 'login'
                  ? { email, password }
                  : { email, password, name: name || 'Twiggy User', city, diet }
              );
            } catch (e) {
              setErr(e instanceof Error ? e.message : 'Auth failed');
            }
          }}
          className="w-full bg-orange-500 hover:bg-orange-600 text-white py-2 rounded-xl font-medium text-sm"
        >
          {mode === 'login' ? 'Sign In' : 'Sign Up'}
        </button>

        <button
          onClick={() => setMode(mode === 'login' ? 'signup' : 'login')}
          className="w-full text-xs text-slate-400 hover:text-slate-200"
        >
          {mode === 'login' ? 'Need an account? Sign up' : 'Already have an account? Sign in'}
        </button>
      </div>
    </div>
  );
}
