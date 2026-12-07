import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  Copy,
  Database,
  Eye,
  EyeOff,
  FileText,
  Layers,
  Loader2,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  PanelLeftClose,
  Plus,
  ShieldCheck,
  Square,
  Sun,
} from "lucide-react";
import MarkdownRenderer from "./components/MarkdownRenderer";
import {
  type AuthUser,
  type ChatbotSummary,
  fetchBotThreads,
  fetchChatbots,
  fetchCurrentUser,
  fetchThreadMessages,
  loginWithPassword,
  logoutSession,
  streamGptChat,
} from "./lib/chatApi";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  isError?: boolean;
}

interface ChatSession {
  id: string;
  title: string;
  /** Short user_thread_id passed to POST /chat */
  threadId: string | null;
  /** Full isolated thread_id ({tenant_id}_{chatbot_id}_{user_thread_id}) used for GET /threads/{id}/messages */
  fullThreadId: string | null;
  messages: ChatMessage[];
  loadedFromDb: boolean;
  totalMessages?: number;
}

const STARTER_CARDS = [
  {
    icon: FileText,
    label: "Key Topics",
    prompt: "Summarize the key topics covered in the knowledge base",
  },
  {
    icon: ShieldCheck,
    label: "Policies & Rules",
    prompt: "What policies, guidelines, or procedures are documented?",
  },
  {
    icon: Layers,
    label: "Products & Features",
    prompt: "List the main products, services, or features available",
  },
  {
    icon: BookOpen,
    label: "Document Overview",
    prompt: "Give me a quick overview of the uploaded documents",
  },
];

function uid(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function extractUserThreadId(fullThreadId: string, chatbotId: string): string {
  const marker = `_${chatbotId}_`;
  const idx = fullThreadId.indexOf(marker);
  if (idx !== -1) {
    return fullThreadId.slice(idx + marker.length);
  }
  const parts = fullThreadId.split("_");
  return parts.length >= 3 ? parts.slice(2).join("_") : fullThreadId;
}

function makeFreshSession(): ChatSession {
  return {
    id: uid(),
    title: "New chat",
    threadId: null,
    fullThreadId: null,
    messages: [],
    loadedFromDb: true,
  };
}

export default function App() {
  const urlChatbotId = useMemo(
    () => new URLSearchParams(window.location.search).get("chatbotId") || "",
    []
  );

  // Auth state
  const [authLoading, setAuthLoading] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  // Chatbot selection state (Internal Knowledge GPT bots only)
  const [chatbots, setChatbots] = useState<ChatbotSummary[]>([]);
  const [botsLoading, setBotsLoading] = useState(false);
  const [selectedBotId, setSelectedBotId] = useState<string>(urlChatbotId);

  // Theme & UI state (default to unique Aurora Pearl light canvas)
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    return localStorage.getItem("gpt_ui_theme_v2") === "dark";
  });
  const [sidebarOpen, setSidebarOpen] = useState(true);

  // DB-backed sessions state (no localStorage)
  const [sessions, setSessions] = useState<ChatSession[]>([makeFreshSession()]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [messagesLoading, setMessagesLoading] = useState(false);

  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    localStorage.setItem("gpt_ui_theme_v2", darkMode ? "dark" : "light");
  }, [darkMode]);

  // Check active session on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const me = await fetchCurrentUser();
        if (!cancelled) setUser(me);
      } catch {
        if (!cancelled) setUser(null);
      } finally {
        if (!cancelled) setAuthLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Load Internal Knowledge GPT chatbots after login
  useEffect(() => {
    if (!user) {
      setChatbots([]);
      return;
    }
    let cancelled = false;
    setBotsLoading(true);
    (async () => {
      try {
        const allBots = await fetchChatbots();
        const list = allBots.filter((b) => b.bot_mode === "internal_gpt");
        if (cancelled) return;
        setChatbots(list);
        if (list.length > 0) {
          const urlMatch = urlChatbotId && list.find((b) => String(b.id) === urlChatbotId);
          const chosen = urlMatch || list[0];
          setSelectedBotId((prev) =>
            prev && list.some((b) => String(b.id) === prev) ? prev : String(chosen.id)
          );
        } else {
          setSelectedBotId("");
        }
      } catch {
        if (!cancelled) setChatbots([]);
      } finally {
        if (!cancelled) setBotsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, urlChatbotId]);

  // Load DB threads whenever selectedBotId changes
  useEffect(() => {
    if (!user || !selectedBotId) return;
    let cancelled = false;
    setThreadsLoading(true);

    (async () => {
      try {
        const dbThreads = await fetchBotThreads(selectedBotId);
        if (cancelled) return;

        const fresh = makeFreshSession();
        const mapped: ChatSession[] = dbThreads.map((t, index) => {
          const shortId = extractUserThreadId(t.thread_id, selectedBotId);
          return {
            id: t.thread_id,
            title: t.title || `Chat ${dbThreads.length - index}`,
            threadId: shortId,
            fullThreadId: t.thread_id,
            messages: [],
            loadedFromDb: false,
            totalMessages: t.total_messages,
          };
        });

        setSessions([fresh, ...mapped]);
        setActiveSessionId(fresh.id);
      } catch {
        if (!cancelled) {
          const fresh = makeFreshSession();
          setSessions([fresh]);
          setActiveSessionId(fresh.id);
        }
      } finally {
        if (!cancelled) setThreadsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user, selectedBotId]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? null,
    [sessions, activeSessionId]
  );

  const selectedBot = useMemo(
    () => chatbots.find((b) => String(b.id) === selectedBotId) ?? null,
    [chatbots, selectedBotId]
  );

  // Load messages from DB when selecting an existing thread
  useEffect(() => {
    if (!user || !activeSession || activeSession.loadedFromDb || !activeSession.fullThreadId) {
      return;
    }
    let cancelled = false;
    const targetId = activeSession.id;
    const fullTid = activeSession.fullThreadId;
    setMessagesLoading(true);

    (async () => {
      try {
        const dbMsgs = await fetchThreadMessages(fullTid);
        if (cancelled) return;

        const mapped: ChatMessage[] = dbMsgs
          .filter(
            (m) =>
              (m.role === "human" || m.role === "ai") &&
              typeof m.content === "string" &&
              m.content.trim()
          )
          .map((m, idx) => ({
            id: `${m.task_id || "db"}_${m.idx ?? idx}`,
            role: m.role === "human" ? "user" : "assistant",
            content: m.content,
          }));

        const firstUserMsg = mapped.find((m) => m.role === "user");
        setSessions((prev) =>
          prev.map((s) =>
            s.id === targetId
              ? {
                  ...s,
                  title: firstUserMsg
                    ? firstUserMsg.content.slice(0, 42) +
                      (firstUserMsg.content.length > 42 ? "..." : "")
                    : s.title,
                  messages: mapped,
                  loadedFromDb: true,
                }
              : s
          )
        );
      } catch {
        if (!cancelled) {
          setSessions((prev) =>
            prev.map((s) => (s.id === targetId ? { ...s, loadedFromDb: true } : s))
          );
        }
      } finally {
        if (!cancelled) setMessagesLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user, activeSession]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeSession?.messages.length, streaming]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loginEmail.trim() || !loginPassword || loggingIn) return;
    setLoginError("");
    setLoggingIn(true);
    try {
      const loggedInUser = await loginWithPassword(loginEmail, loginPassword);
      setUser(loggedInUser);
      setLoginPassword("");
    } catch (err: unknown) {
      setLoginError(err instanceof Error ? err.message : "Login failed.");
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    try {
      await logoutSession();
    } finally {
      setUser(null);
      setChatbots([]);
      setSelectedBotId("");
      const fresh = makeFreshSession();
      setSessions([fresh]);
      setActiveSessionId(fresh.id);
    }
  };

  const createNewChat = () => {
    if (streaming) return;
    const fresh = makeFreshSession();
    setSessions((prev) => [fresh, ...prev]);
    setActiveSessionId(fresh.id);
  };

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
  };

  const handleSend = async (promptText?: string) => {
    const text = (promptText ?? input).trim();
    if (!text || streaming || !selectedBotId || !activeSession) return;

    if (!promptText) {
      setInput("");
      if (textareaRef.current) {
        textareaRef.current.style.height = "auto";
      }
    }

    const userMsg: ChatMessage = { id: uid(), role: "user", content: text };
    const assistantMsgId = uid();
    const assistantPlaceholder: ChatMessage = {
      id: assistantMsgId,
      role: "assistant",
      content: "",
    };

    const currentSessionId = activeSession.id;
    const currentThreadId = activeSession.threadId;

    setSessions((prev) =>
      prev.map((s) =>
        s.id === currentSessionId
          ? {
              ...s,
              title: s.messages.length === 0 ? text.slice(0, 42) : s.title,
              messages: [...s.messages, userMsg, assistantPlaceholder],
              loadedFromDb: true,
            }
          : s
      )
    );

    setStreaming(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamGptChat(
        {
          chatbotId: selectedBotId,
          message: text,
          threadId: currentThreadId,
        },
        {
          onThreadId: (tid) => {
            setSessions((prev) =>
              prev.map((s) =>
                s.id === currentSessionId
                  ? {
                      ...s,
                      threadId: tid,
                      fullThreadId:
                        s.fullThreadId ||
                        (user?.tenant_id
                          ? `${user.tenant_id}_${selectedBotId}_${tid}`
                          : null),
                    }
                  : s
              )
            );
          },
          onToken: (tokenContent) => {
            setSessions((prev) =>
              prev.map((s) =>
                s.id === currentSessionId
                  ? {
                      ...s,
                      messages: s.messages.map((m) =>
                        m.id === assistantMsgId ? { ...m, content: tokenContent } : m
                      ),
                    }
                  : s
              )
            );
          },
          onError: (errMsg) => {
            setSessions((prev) =>
              prev.map((s) =>
                s.id === currentSessionId
                  ? {
                      ...s,
                      messages: s.messages.map((m) =>
                        m.id === assistantMsgId
                          ? { ...m, content: errMsg, isError: true }
                          : m
                      ),
                    }
                  : s
              )
            );
          },
        },
        controller.signal
      );
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === "AbortError") {
        return;
      }
      const errText =
        err instanceof Error ? err.message : "Failed to reach assistant.";
      setSessions((prev) =>
        prev.map((s) =>
          s.id === currentSessionId
            ? {
                ...s,
                messages: s.messages.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, content: errText, isError: true }
                    : m
                ),
              }
            : s
        )
      );
    } finally {
      abortRef.current = null;
      setStreaming(false);
    }
  };

  // Loading session check
  if (authLoading) {
    return (
      <div
        className={`min-h-screen flex items-center justify-center ${
          darkMode
            ? "bg-aurora-midnight text-slate-100"
            : "bg-aurora-light text-slate-900"
        }`}
      >
        <div className="flex flex-col items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center shadow-lg shadow-emerald-500/20 overflow-hidden p-2">
            <img
              src={`${import.meta.env.BASE_URL}favicon.svg`}
              alt="QueryClerk"
              className="w-full h-full object-contain animate-pulse"
            />
          </div>
          <span className="text-xs font-medium text-slate-500">
            Restoring workspace...
          </span>
        </div>
      </div>
    );
  }

  // Premium Login screen
  if (!user) {
    return (
      <div
        className={`relative min-h-screen flex items-center justify-center p-4 overflow-hidden ${
          darkMode
            ? "bg-aurora-midnight text-slate-100"
            : "bg-aurora-light text-slate-900"
        }`}
      >
        {/* Subtle dot-grid texture */}
        <div
          className={`pointer-events-none absolute inset-0 ${
            darkMode ? "bg-dot-grid-dark" : "bg-dot-grid-light"
          }`}
        />

        <div className="relative w-full max-w-[420px]">
          <form
            onSubmit={handleLoginSubmit}
            className={`rounded-3xl border p-7 shadow-2xl backdrop-blur-xl space-y-5 ${
              darkMode
                ? "bg-slate-900/80 border-slate-700/70 shadow-black/40"
                : "bg-white/85 border-white/90 shadow-slate-300/60"
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white flex items-center justify-center shadow-lg shadow-emerald-500/25 overflow-hidden p-1.5">
                  <img
                    src={`${import.meta.env.BASE_URL}favicon.svg`}
                    alt="QueryClerk"
                    className="w-full h-full object-contain"
                  />
                </div>
                <div>
                  <h1 className="text-lg font-semibold tracking-tight">
                    QueryClerk
                  </h1>
                  <p className="text-xs text-zinc-400">
                    Internal Knowledge Workspace
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDarkMode((d) => !d)}
                className={`p-2 rounded-xl border transition-colors ${
                  darkMode
                    ? "border-zinc-800 hover:bg-zinc-800 text-zinc-400"
                    : "border-slate-200 hover:bg-slate-100 text-slate-600"
                }`}
                title="Toggle theme"
              >
                {darkMode ? (
                  <Sun className="w-4 h-4" />
                ) : (
                  <Moon className="w-4 h-4" />
                )}
              </button>
            </div>

            <div className="space-y-1">
              <h2 className="text-sm font-medium">Sign in to continue</h2>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Access your Internal Knowledge GPT assistants and synced
                conversation history.
              </p>
            </div>

            {loginError && (
              <div className="rounded-2xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-400">
                {loginError}
              </div>
            )}

            <div className="space-y-3.5">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-400">
                  Email address
                </label>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="you@company.com"
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-sm outline-none transition-all focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 ${
                    darkMode
                      ? "bg-[#1d2129] border-zinc-700/80 text-zinc-100 placeholder:text-zinc-500"
                      : "bg-slate-50 border-slate-300 text-slate-900 placeholder:text-slate-400"
                  }`}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-400">
                  Password
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    required
                    autoComplete="current-password"
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="Enter your password"
                    className={`w-full rounded-xl border px-3.5 py-2.5 pr-10 text-sm outline-none transition-all focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 ${
                      darkMode
                        ? "bg-[#1d2129] border-zinc-700/80 text-zinc-100 placeholder:text-zinc-500"
                        : "bg-slate-50 border-slate-300 text-slate-900 placeholder:text-slate-400"
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200"
                    tabIndex={-1}
                  >
                    {showPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={loggingIn}
              className="w-full rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-50 text-white py-2.5 text-sm font-semibold shadow-lg shadow-emerald-600/25 transition-all flex items-center justify-center gap-2"
            >
              {loggingIn ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Signing in...
                </>
              ) : (
                "Sign In"
              )}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const botName = selectedBot?.name || "Internal Knowledge GPT";
  const userLabel = user.username || user.email || "User";
  const userInitial = userLabel.charAt(0).toUpperCase();

  return (
    <div
      className={`relative h-screen flex overflow-hidden ${
        darkMode
          ? "bg-aurora-midnight text-slate-100"
          : "bg-aurora-light text-slate-900"
      }`}
    >
      <div
        className={`pointer-events-none absolute inset-0 ${
          darkMode ? "bg-dot-grid-dark" : "bg-dot-grid-light"
        }`}
      />
      {/* Sidebar */}
      <aside
        className={`relative z-10 ${
          sidebarOpen ? "w-[276px]" : "w-0"
        } shrink-0 transition-all duration-200 overflow-hidden border-r backdrop-blur-xl flex flex-col ${
          darkMode
            ? "bg-slate-900/75 border-slate-800/80"
            : "bg-white/75 border-slate-200/80"
        }`}
      >
        {/* Brand & New Chat */}
        <div className="p-3.5 space-y-3">
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-emerald-500 to-teal-600 text-white flex items-center justify-center shadow-sm shadow-emerald-500/20 overflow-hidden p-1">
                <img
                  src={`${import.meta.env.BASE_URL}favicon.svg`}
                  alt="QueryClerk"
                  className="w-full h-full object-contain"
                />
              </div>
              <span className="text-sm font-semibold tracking-tight">
                QueryClerk
              </span>
            </div>
            <button
              onClick={() => setSidebarOpen(false)}
              className={`p-1.5 rounded-lg transition-colors ${
                darkMode
                  ? "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                  : "text-slate-500 hover:bg-slate-200"
              }`}
              title="Collapse sidebar"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          </div>

          <button
            onClick={createNewChat}
            disabled={streaming || !selectedBotId}
            className={`w-full flex items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-xs font-semibold transition-all shadow-sm ${
              darkMode
                ? "bg-zinc-800/90 hover:bg-zinc-700/90 border border-zinc-700/70 text-zinc-100 disabled:opacity-40"
                : "bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 disabled:opacity-40"
            }`}
          >
            <Plus className="w-4 h-4 text-emerald-500" />
            New conversation
          </button>

          {/* Assistant Selector */}
          <div className="space-y-1">
            <label className="px-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Assistant
            </label>
            <div className="relative">
              <Bot className="w-3.5 h-3.5 text-emerald-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                value={selectedBotId}
                onChange={(e) => setSelectedBotId(e.target.value)}
                disabled={botsLoading || chatbots.length === 0}
                className={`w-full appearance-none rounded-xl border pl-8 pr-8 py-2 text-xs font-medium outline-none transition-colors ${
                  darkMode
                    ? "bg-[#15181e] border-zinc-800 text-zinc-200 hover:border-zinc-700 focus:border-emerald-500/60"
                    : "bg-white border-slate-200 text-slate-800 hover:border-slate-300"
                }`}
              >
                {chatbots.length === 0 ? (
                  <option value="">
                    {botsLoading
                      ? "Loading assistants..."
                      : "No Internal Knowledge GPT"}
                  </option>
                ) : (
                  chatbots.map((b) => (
                    <option key={b.id} value={String(b.id)}>
                      {b.name}
                    </option>
                  ))
                )}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-zinc-500 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>
        </div>

        {/* Thread History */}
        <div className="px-3 pb-1 flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            History
          </span>
          <span className="inline-flex items-center gap-1 text-[10px] text-emerald-500/90">
            <Database className="w-2.5 h-2.5" />
            Synced
          </span>
        </div>

        <div className="flex-1 overflow-y-auto px-2.5 space-y-1 pb-3">
          {threadsLoading ? (
            <div className="flex items-center gap-2 px-2.5 py-3 text-xs text-zinc-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-500" />
              <span>Loading history...</span>
            </div>
          ) : (
            sessions.map((s) => {
              const isActive = s.id === activeSession?.id;
              return (
                <button
                  type="button"
                  key={s.id}
                  onClick={() => !streaming && setActiveSessionId(s.id)}
                  className={`w-full text-left flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-xs transition-all ${
                    isActive
                      ? darkMode
                        ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 font-medium"
                        : "bg-emerald-50 text-emerald-800 border border-emerald-200 font-medium"
                      : darkMode
                      ? "text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200 border border-transparent"
                      : "text-slate-600 hover:bg-slate-200/60 hover:text-slate-900 border border-transparent"
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5 shrink-0 opacity-75" />
                  <span className="flex-1 truncate">{s.title}</span>
                </button>
              );
            })
          )}
        </div>

        {/* User Footer */}
        <div
          className={`p-3 border-t ${
            darkMode ? "border-zinc-800/80" : "border-slate-200"
          }`}
        >
          <div
            className={`flex items-center justify-between gap-2 rounded-2xl p-2 ${
              darkMode ? "bg-[#15181e]" : "bg-white border border-slate-200"
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-7 h-7 rounded-full bg-gradient-to-br from-emerald-500 to-teal-600 text-white text-xs font-bold flex items-center justify-center shrink-0">
                {userInitial}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-medium truncate">{userLabel}</p>
                <p className="text-[10px] text-zinc-500 truncate">
                  {user.email}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-0.5 shrink-0">
              <button
                onClick={() => setDarkMode((d) => !d)}
                className={`p-1.5 rounded-lg transition-colors ${
                  darkMode
                    ? "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                    : "text-slate-500 hover:bg-slate-100"
                }`}
                title="Toggle theme"
              >
                {darkMode ? (
                  <Sun className="w-3.5 h-3.5" />
                ) : (
                  <Moon className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                onClick={handleLogout}
                title="Sign out"
                className={`p-1.5 rounded-lg transition-colors ${
                  darkMode
                    ? "text-zinc-400 hover:text-red-400 hover:bg-zinc-800"
                    : "text-slate-500 hover:text-red-600 hover:bg-slate-100"
                }`}
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main area */}
      <main className="flex-1 flex flex-col min-w-0 relative">
        {/* Top bar */}
        <header
          className={`h-14 shrink-0 flex items-center justify-between px-4 sm:px-6 border-b backdrop-blur-md z-10 ${
            darkMode
              ? "bg-slate-900/55 border-slate-800/70"
              : "bg-white/60 border-slate-200/80"
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            {!sidebarOpen && (
              <button
                onClick={() => setSidebarOpen(true)}
                className={`p-2 rounded-xl transition-colors ${
                  darkMode ? "hover:bg-zinc-800" : "hover:bg-slate-100"
                }`}
                title="Open sidebar"
              >
                <Menu className="w-4 h-4" />
              </button>
            )}
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-7 h-7 rounded-xl bg-emerald-500/15 text-emerald-500 flex items-center justify-center shrink-0 overflow-hidden p-1">
                <img
                  src={`${import.meta.env.BASE_URL}favicon.svg`}
                  alt="QueryClerk"
                  className="w-full h-full object-contain"
                />
              </div>
              <div className="min-w-0">
                <h1 className="text-sm font-semibold truncate">{botName}</h1>
                {selectedBot?.description && (
                  <p className="text-[11px] text-zinc-500 truncate max-w-md hidden sm:block">
                    {selectedBot.description}
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="inline-flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
              Internal GPT
            </span>
          </div>
        </header>

        {/* Messages or Welcome State */}
        <div className="flex-1 overflow-y-auto">
          {messagesLoading ? (
            <div className="h-full flex flex-col items-center justify-center text-sm text-zinc-400 gap-3">
              <Loader2 className="w-5 h-5 animate-spin text-emerald-500" />
              <span className="text-xs">Loading conversation history...</span>
            </div>
          ) : !activeSession || activeSession.messages.length === 0 ? (
            <div className="relative h-full flex flex-col items-center justify-center px-4 py-10 max-w-3xl mx-auto text-center">
              <div className="pointer-events-none absolute top-1/4 left-1/2 -translate-x-1/2 w-80 h-44 rounded-full bg-emerald-500/10 blur-[90px]" />

              <div className="relative w-14 h-14 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white flex items-center justify-center mb-5 shadow-xl shadow-emerald-500/25 overflow-hidden p-2.5">
                <img
                  src={`${import.meta.env.BASE_URL}favicon.svg`}
                  alt="QueryClerk"
                  className="w-full h-full object-contain"
                />
              </div>

              <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight mb-2.5">
                {!botsLoading && chatbots.length === 0
                  ? "No Internal Knowledge GPT Found"
                  : `Ask ${botName} anything`}
              </h2>
              <p className="text-sm text-zinc-400 mb-9 max-w-lg leading-relaxed">
                {!botsLoading && chatbots.length === 0
                  ? "Only chatbots created with Internal Knowledge GPT mode appear here. Create one in your dashboard first."
                  : "Get instant, citation-backed answers grounded strictly in your organization's uploaded documents and knowledge base."}
              </p>

              {selectedBotId && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full max-w-2xl">
                  {STARTER_CARDS.map((card) => {
                    const Icon = card.icon;
                    return (
                      <button
                        key={card.label}
                        onClick={() => handleSend(card.prompt)}
                        className={`group text-left rounded-2xl border p-4 transition-all ${
                          darkMode
                            ? "border-zinc-800/90 bg-[#16191f] hover:bg-[#1c2028] hover:border-emerald-500/40"
                            : "border-slate-200 bg-slate-50/80 hover:bg-white hover:border-emerald-400 hover:shadow-sm"
                        }`}
                      >
                        <div className="flex items-center gap-2 mb-1.5">
                          <Icon className="w-3.5 h-3.5 text-emerald-500" />
                          <span className="text-xs font-semibold">
                            {card.label}
                          </span>
                        </div>
                        <p className="text-xs text-zinc-400 leading-relaxed group-hover:text-zinc-300">
                          {card.prompt}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="max-w-3xl mx-auto px-4 sm:px-6 py-8 space-y-7">
              {activeSession.messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`animate-msg-in flex ${
                    msg.role === "user" ? "justify-end" : "justify-start"
                  }`}
                >
                  {msg.role === "user" ? (
                    <div
                      className={`max-w-[82%] rounded-2xl rounded-br-md px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap shadow-sm ${
                        darkMode
                          ? "bg-[#232730] text-zinc-100 border border-zinc-700/50"
                          : "bg-slate-900 text-white"
                      }`}
                    >
                      {msg.content}
                    </div>
                  ) : (
                    <div className="group flex items-start gap-3.5 max-w-full w-full">
                      <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-emerald-500/20 to-teal-500/20 border border-emerald-500/30 text-emerald-500 flex items-center justify-center shrink-0 mt-0.5 overflow-hidden p-1.5">
                        <img
                          src={`${import.meta.env.BASE_URL}favicon.svg`}
                          alt="QueryClerk"
                          className="w-full h-full object-contain"
                        />
                      </div>
                      <div className="flex-1 min-w-0 pt-0.5">
                        {msg.content ? (
                          <div
                            className={`text-[14.5px] ${
                              msg.isError ? "text-red-400" : ""
                            }`}
                          >
                            <MarkdownRenderer content={msg.content} />
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 py-2.5 text-zinc-400 text-xs">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-bounce [animation-delay:-0.3s]" />
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-bounce [animation-delay:-0.15s]" />
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-bounce" />
                            <span className="ml-1.5">Searching knowledge base...</span>
                          </div>
                        )}

                        {msg.content && !streaming && !msg.isError && (
                          <div className="mt-2 flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                            <button
                              onClick={() => {
                                navigator.clipboard.writeText(msg.content);
                                setCopiedMsgId(msg.id);
                                setTimeout(() => setCopiedMsgId(null), 1500);
                              }}
                              className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-medium transition-colors ${
                                darkMode
                                  ? "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800"
                                  : "text-slate-500 hover:text-slate-800 hover:bg-slate-100"
                              }`}
                            >
                              {copiedMsgId === msg.id ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-500" />
                                  Copied
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  Copy response
                                </>
                              )}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ))}
              <div ref={scrollEndRef} />
            </div>
          )}
        </div>

        {/* Floating Composer */}
        <div className="px-4 sm:px-6 pb-5 pt-2 max-w-3xl w-full mx-auto">
          <div
            className={`rounded-3xl border px-4 py-2.5 flex items-end gap-2.5 transition-all shadow-lg ${
              darkMode
                ? "bg-[#1a1d24] border-zinc-700/70 focus-within:border-emerald-500/60 focus-within:ring-2 focus-within:ring-emerald-500/15 shadow-black/30"
                : "bg-white border-slate-300 focus-within:border-emerald-500 focus-within:ring-2 focus-within:ring-emerald-500/15 shadow-slate-200/70"
            }`}
          >
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                e.target.style.height = "auto";
                e.target.style.height = `${Math.min(
                  e.target.scrollHeight,
                  180
                )}px`;
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder={
                selectedBotId ? `Message ${botName}...` : "Select an assistant..."
              }
              disabled={!selectedBotId}
              className="flex-1 bg-transparent resize-none outline-none text-sm py-2 max-h-[180px] placeholder:text-zinc-500"
            />
            {streaming ? (
              <button
                onClick={handleStop}
                className="w-9 h-9 rounded-full bg-red-500 hover:bg-red-600 text-white flex items-center justify-center shrink-0 transition-colors shadow-sm"
                title="Stop generating"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            ) : (
              <button
                onClick={() => handleSend()}
                disabled={!input.trim() || !selectedBotId}
                className="w-9 h-9 rounded-full bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-35 text-white flex items-center justify-center shrink-0 transition-all shadow-md shadow-emerald-600/25"
                title="Send message"
              >
                <ArrowUp className="w-4 h-4" />
              </button>
            )}
          </div>
          <p className="text-[11px] text-center text-zinc-500 mt-2">
            Press <kbd className="font-mono">Enter</kbd> to send ·{" "}
            <kbd className="font-mono">Shift + Enter</kbd> for a new line ·
            Synced with PostgreSQL
          </p>
        </div>
      </main>
    </div>
  );
}
