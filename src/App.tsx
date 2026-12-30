import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowRight,
  Check,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  Plus,
  RotateCcw,
  SquarePen,
  Square,
  Sun,
  X,
} from "lucide-react";
import MarkdownRenderer from "./components/MarkdownRenderer";
import AssistantPicker from "./components/AssistantPicker";
import CompanyPicker from "./components/CompanyPicker";
import CompanySwitcher, { openCompanyFresh } from "./components/CompanySwitcher";
import { SESSION_ENDED_EVENT } from "./lib/session";
import {
  type AuthUser,
  type ChatbotSummary,
  type CompanyChoice,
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
  /** Raw error text from the server, shown small under the plain message */
  errorDetail?: string;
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
  /** True when loading this thread's messages failed */
  loadError?: boolean;
  totalMessages?: number;
}

/** Starting questions shown in an empty conversation (same prompts as before, now a plain list) */
const STARTER_PROMPTS = [
  "Summarize the key topics covered in the knowledge base",
  "What policies, guidelines, or procedures are documented?",
  "List the main products, services, or features available",
  "Give me a quick overview of the uploaded documents",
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

function isNetworkError(text: string): boolean {
  const t = text.toLowerCase();
  return (
    t.includes("failed to fetch") ||
    t.includes("network") ||
    t.includes("cannot reach")
  );
}

/** Turn a raw login error into plain language; keep unknown server text as is. */
function friendlyLoginError(raw: string): string {
  const t = raw.toLowerCase();
  if (isNetworkError(raw)) {
    return "Can't reach the server. Check your connection and try again.";
  }
  if (/(401|invalid|incorrect|credential|password)/.test(t)) {
    return "That email and password don't match. Check both and try again.";
  }
  return raw || "Sign-in failed. Try again in a moment.";
}

/** Plain-language message for a failed answer. The raw text is kept as errorDetail. */
function friendlyChatError(raw: string): string {
  const t = raw.toLowerCase();
  if (isNetworkError(raw)) {
    return "Couldn't reach the assistant. Check your connection, then retry.";
  }
  if (/(401|403|unauthori|session expired)/.test(t)) {
    return "Your session may have expired. Sign in again, then retry.";
  }
  return "The assistant couldn't answer this time. Retry, or rephrase the question.";
}

/** The portal's theme key (naxape-chat-core ThemeContext): one choice for both apps on the same site */
const THEME_KEY = "sincript_theme";

// Sidebar is a pinned column from 1024px (laptop, iPad landscape); a drawer below that (phones, iPad portrait)
const DESKTOP_QUERY = "(min-width: 1024px)";

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

function useIsDesktop(): boolean {
  return useMediaQuery(DESKTOP_QUERY);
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
  /** Set after the password was accepted when the user has several companies: pick one before entering */
  const [companyChoice, setCompanyChoice] = useState<CompanyChoice[] | null>(null);

  // Chatbot selection state (Internal Knowledge GPT bots only)
  const [chatbots, setChatbots] = useState<ChatbotSummary[]>([]);
  const [botsLoading, setBotsLoading] = useState(false);
  const [selectedBotId, setSelectedBotId] = useState<string>(urlChatbotId);

  // Theme: the user's saved choice (shared with the portal via "sincript_theme"), otherwise the OS setting
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    const saved = localStorage.getItem(THEME_KEY) || localStorage.getItem("gpt_ui_theme_v2");
    if (saved) return saved === "dark";
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  });
  const isDesktop = useIsDesktop();
  /** From 640px an empty chat shows the composer in the middle of the page, as ChatGPT/Gemini/Claude do */
  const isWide = useMediaQuery("(min-width: 640px)");
  // Closed by default on phones so the chat gets the full width
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(
    () => window.matchMedia(DESKTOP_QUERY).matches
  );
  /** The sidebar state the user last chose on desktop, restored when the window widens again */
  const desktopSidebarPref = useRef(true);
  /** Off for a moment while the layout switches, so the sidebar doesn't animate across */
  const [sidebarAnimate, setSidebarAnimate] = useState(true);
  const firstLayoutRef = useRef(true);

  // Crossing the phone/desktop breakpoint: phones always start with the drawer closed;
  // desktop gets back whatever the user last chose there.
  useEffect(() => {
    if (firstLayoutRef.current) {
      firstLayoutRef.current = false;
      return;
    }
    setSidebarAnimate(false);
    setSidebarOpen(isDesktop ? desktopSidebarPref.current : false);
    const t = window.setTimeout(() => setSidebarAnimate(true), 60);
    return () => window.clearTimeout(t);
  }, [isDesktop]);

  /** Open/close the sidebar from a user action, remembering the choice on desktop */
  const setSidebar = (open: boolean) => {
    setSidebarOpen(open);
    if (isDesktop) desktopSidebarPref.current = open;
  };
  const [botsError, setBotsError] = useState(false);
  const [botsReload, setBotsReload] = useState(0);
  const [threadsError, setThreadsError] = useState(false);
  const [threadsReload, setThreadsReload] = useState(0);
  /** Text read out by screen readers (aria-live region) */
  const [announcement, setAnnouncement] = useState("");
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);

  // DB-backed sessions state (no localStorage)
  const [sessions, setSessions] = useState<ChatSession[]>([makeFreshSession()]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [messagesLoading, setMessagesLoading] = useState(false);

  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  /** Whether the message list is scrolled to (near) the bottom; streaming follows only then */
  const atBottomRef = useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    localStorage.setItem(THEME_KEY, darkMode ? "dark" : "light");
    // Drives Tailwind's `dark:` variant (see @custom-variant in index.css)
    document.documentElement.classList.toggle("dark", darkMode);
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

  // The session ended (signed out elsewhere, access removed): back to the sign-in page
  useEffect(() => {
    const onEnded = () => setUser(null);
    window.addEventListener(SESSION_ENDED_EVENT, onEnded);
    return () => window.removeEventListener(SESSION_ENDED_EVENT, onEnded);
  }, []);

  // The portal and other tabs share this session. If the company was switched there, load that one here too
  const companyId = user?.company_id;
  useEffect(() => {
    if (!companyId) return;
    const onVisible = async () => {
      if (document.visibilityState !== "visible") return;
      const me = await fetchCurrentUser().catch(() => null);
      if (me?.company_id && me.company_id !== companyId) openCompanyFresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [companyId]);

  // Load Internal Knowledge GPT chatbots after login
  useEffect(() => {
    if (!user) {
      setChatbots([]);
      return;
    }
    let cancelled = false;
    setBotsLoading(true);
    setBotsError(false);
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
        if (!cancelled) {
          setChatbots([]);
          setBotsError(true);
        }
      } finally {
        if (!cancelled) setBotsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, urlChatbotId, botsReload]);

  // Load DB threads whenever selectedBotId changes
  useEffect(() => {
    if (!user || !selectedBotId) return;
    let cancelled = false;
    setThreadsLoading(true);
    setThreadsError(false);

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
          setThreadsError(true);
        }
      } finally {
        if (!cancelled) setThreadsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user, selectedBotId, threadsReload]);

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
            prev.map((s) =>
              s.id === targetId ? { ...s, loadedFromDb: true, loadError: true } : s
            )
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

  // Follow the answer while it streams, but only if the reader is already at the bottom
  const lastMessage = activeSession?.messages[activeSession.messages.length - 1];
  const lastContentLength = lastMessage?.content.length ?? 0;
  useEffect(() => {
    if (!atBottomRef.current) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeSession?.id, activeSession?.messages.length, lastContentLength]);

  const handleMessagesScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    atBottomRef.current = nearBottom;
    setShowJumpToLatest(!nearBottom);
  };

  const jumpToLatest = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    atBottomRef.current = true;
    setShowJumpToLatest(false);
  };

  const selectSession = (id: string) => {
    setActiveSessionId(id);
    atBottomRef.current = true;
    setShowJumpToLatest(false);
    if (!isDesktop) setSidebarOpen(false);
  };

  const retryLoadMessages = (sessionId: string) => {
    setSessions((prev) =>
      prev.map((s) =>
        s.id === sessionId ? { ...s, loadedFromDb: false, loadError: false } : s
      )
    );
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loginEmail.trim() || !loginPassword || loggingIn) return;
    setLoginError("");
    setLoggingIn(true);
    try {
      const result = await loginWithPassword(loginEmail, loginPassword);
      setLoginPassword("");
      if (!result.user || result.companies.length > 1) setCompanyChoice(result.companies);
      else setUser(result.user);
    } catch (err: unknown) {
      setLoginError(friendlyLoginError(err instanceof Error ? err.message : ""));
    } finally {
      setLoggingIn(false);
    }
  };

  const handleCompanyChosen = (chosen: AuthUser) => {
    setCompanyChoice(null);
    setUser(chosen);
  };

  const handleBackToSignIn = () => {
    void logoutSession().catch(() => undefined); // the sign-in already opened a session on the server
    setCompanyChoice(null);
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
    if (!selectedBotId) return;
    // Reuse an empty, unsaved chat instead of piling up "New chat" rows
    const existingEmpty = sessions.find(
      (s) => s.messages.length === 0 && !s.fullThreadId
    );
    if (existingEmpty) {
      selectSession(existingEmpty.id);
    } else {
      const fresh = makeFreshSession();
      setSessions((prev) => [fresh, ...prev]);
      selectSession(fresh.id);
    }
    requestAnimationFrame(() => textareaRef.current?.focus());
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
    atBottomRef.current = true;
    setShowJumpToLatest(false);
    setAnnouncement(`${selectedBot?.name || "The assistant"} is answering.`);
    const controller = new AbortController();
    abortRef.current = controller;
    let failed = false;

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
            failed = true;
            const friendly = friendlyChatError(errMsg);
            setAnnouncement(friendly);
            setSessions((prev) =>
              prev.map((s) =>
                s.id === currentSessionId
                  ? {
                      ...s,
                      messages: s.messages.map((m) =>
                        m.id === assistantMsgId
                          ? { ...m, content: friendly, errorDetail: errMsg, isError: true }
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
        setAnnouncement("Stopped.");
        return;
      }
      failed = true;
      const rawText = err instanceof Error ? err.message : "";
      const friendly = friendlyChatError(rawText);
      setAnnouncement(friendly);
      setSessions((prev) =>
        prev.map((s) =>
          s.id === currentSessionId
            ? {
                ...s,
                messages: s.messages.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, content: friendly, errorDetail: rawText, isError: true }
                    : m
                ),
              }
            : s
        )
      );
    } finally {
      abortRef.current = null;
      setStreaming(false);
      if (!failed && !controller.signal.aborted) setAnnouncement("Answer ready.");
    }
  };

  /** Remove a failed answer and its question, then ask the same question again. */
  const handleRetry = (assistantMsgId: string) => {
    if (streaming || !activeSession) return;
    const msgs = activeSession.messages;
    const idx = msgs.findIndex((m) => m.id === assistantMsgId);
    const question = idx > 0 ? msgs[idx - 1] : null;
    if (!question || question.role !== "user") return;
    const sessionId = activeSession.id;
    setSessions((prev) =>
      prev.map((s) =>
        s.id === sessionId
          ? {
              ...s,
              messages: s.messages.filter(
                (m) => m.id !== assistantMsgId && m.id !== question.id
              ),
            }
          : s
      )
    );
    handleSend(question.content);
  };

  // Keyboard shortcuts: Esc stops / closes drawer, Ctrl+Shift+O new chat,
  // Ctrl+B toggles sidebar, "/" focuses the composer.
  useEffect(() => {
    if (!user) return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === "Escape") {
        if (streaming) {
          e.preventDefault();
          handleStop();
        } else if (!isDesktop && sidebarOpen) {
          setSidebarOpen(false);
        }
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        createNewChat();
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebar(!sidebarOpen);
        return;
      }
      if (e.key === "/" && !mod) {
        const t = e.target as HTMLElement;
        if (
          t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.tagName === "SELECT" ||
          t.isContentEditable
        ) {
          return;
        }
        e.preventDefault();
        textareaRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Empty chat on a wide screen: greeting and composer sit together in the middle of the page
  const composerCentered =
    isWide &&
    !messagesLoading &&
    !activeSession?.loadError &&
    (!activeSession || activeSession.messages.length === 0) &&
    !(!botsLoading && !botsError && chatbots.length === 0);
  // The composer moves to the bottom with the first message: keep the cursor in it
  const wasCenteredRef = useRef(composerCentered);
  useEffect(() => {
    if (wasCenteredRef.current && !composerCentered) textareaRef.current?.focus();
    wasCenteredRef.current = composerCentered;
  }, [composerCentered]);

  const focusRing =
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-paper";
  const logoSrc = `${import.meta.env.BASE_URL}favicon.svg`;
  /** Round frosted button, as the portal's header buttons */
  const roundButton = `grid place-items-center size-10 pointer-coarse:size-11 shrink-0 rounded-full glass text-ink transition-colors hover:text-accent-ink disabled:opacity-40 ${focusRing}`;
  const themeButton = (
    <button
      type="button"
      onClick={() => setDarkMode((d) => !d)}
      className={roundButton}
      aria-label={darkMode ? "Switch to light theme" : "Switch to dark theme"}
      title={darkMode ? "Light theme" : "Dark theme"}
    >
      {darkMode ? <Sun className="size-4" /> : <Moon className="size-4" />}
    </button>
  );

  // Loading session check: a quiet placeholder, no copy
  if (authLoading) {
    return (
      <div className="stone-bg min-h-dvh text-ink flex items-center justify-center">
        <div role="status" className="flex items-center gap-2.5 text-sm text-muted">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          <span className="sr-only">Loading</span>
        </div>
      </div>
    );
  }

  // Several companies: choose one before the app opens
  if (!user && companyChoice) {
    return (
      <div className="stone-bg min-h-dvh text-ink flex flex-col">
        <div className="flex justify-end p-4">{themeButton}</div>
        <main className="flex-1 flex items-center justify-center px-4 pb-16">
          <div className="glass w-full max-w-[28rem] rounded-[24px] px-6 py-8 sm:px-9 sm:py-10">
            <div className="flex items-center justify-center gap-2.5">
              <img src={logoSrc} alt="" className="size-11 rounded-[12px]" />
              <span className="text-[22px] font-bold tracking-[-0.03em]">QueryClerk</span>
            </div>
            <h1 className="mt-6 text-center text-[26px] sm:text-[30px] font-bold leading-tight tracking-[-0.035em]">
              Choose a company
            </h1>
            <p className="mt-2 mb-7 text-center text-sm text-muted text-balance">
              You belong to more than one company. Which one do you want to open?
            </p>
            <CompanyPicker
              companies={companyChoice}
              email={loginEmail.trim().toLowerCase()}
              onSwitched={handleCompanyChosen}
            />
            <button
              type="button"
              onClick={handleBackToSignIn}
              className={`mx-auto mt-6 block rounded text-sm font-semibold text-muted hover:text-ink ${focusRing}`}
            >
              Back to sign in
            </button>
          </div>
        </main>
      </div>
    );
  }

  // Sign-in: one frosted card on stone, as the portal's sign-in page
  if (!user) {
    return (
      <div className="stone-bg min-h-dvh text-ink flex flex-col">
        <div className="flex justify-end p-4">{themeButton}</div>
        <main className="flex-1 flex items-center justify-center px-4 pb-16">
          <form
            onSubmit={handleLoginSubmit}
            className="glass w-full max-w-[28rem] rounded-[24px] px-6 py-8 sm:px-9 sm:py-10"
            noValidate={false}
          >
            <div className="flex items-center justify-center gap-2.5">
              <img src={logoSrc} alt="" className="size-11 rounded-[12px]" />
              <span className="text-[22px] font-bold tracking-[-0.03em]">QueryClerk</span>
            </div>

            <h1 className="mt-6 text-center text-[26px] sm:text-[30px] font-bold leading-tight tracking-[-0.035em]">
              Sign in to your account
            </h1>
            <p className="mt-2 text-center text-sm text-muted text-balance">
              Internal Knowledge GPT. Use your work email and password.
            </p>

            {loginError && (
              <div
                role="alert"
                className="mt-6 rounded-xl border border-danger/25 bg-danger-soft px-3.5 py-2.5 text-sm font-medium text-danger"
              >
                {loginError}
              </div>
            )}

            <div className="mt-7 space-y-4">
              <div>
                <label htmlFor="login-email" className="block text-[13px] font-medium mb-1.5">
                  Email address
                </label>
                <input
                  id="login-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="you@company.com"
                  className="w-full h-11 rounded-xl border border-transparent bg-surface-2 px-3.5 text-[15px] text-ink placeholder:text-muted outline-none transition-[border-color,box-shadow] focus:border-accent focus:ring-2 focus:ring-accent/25"
                />
              </div>

              <div>
                <label htmlFor="login-password" className="block text-[13px] font-medium mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showPassword ? "text" : "password"}
                    required
                    autoComplete="current-password"
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    className="w-full h-11 rounded-xl border border-transparent bg-surface-2 pl-3.5 pr-12 text-[15px] text-ink outline-none transition-[border-color,box-shadow] focus:border-accent focus:ring-2 focus:ring-accent/25"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    aria-pressed={showPassword}
                    className={`absolute right-1 top-1/2 -translate-y-1/2 grid place-items-center size-9 rounded-full text-muted hover:text-ink ${focusRing}`}
                  >
                    {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={loggingIn}
              className={`mt-7 w-full h-11 rounded-full bg-accent text-on-accent text-[15px] font-bold transition-colors hover:bg-accent-hover disabled:opacity-60 flex items-center justify-center gap-2 ${focusRing}`}
            >
              {loggingIn ? (
                <>
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  Signing in…
                </>
              ) : (
                "Sign in"
              )}
            </button>
          </form>
        </main>
      </div>
    );
  }

  const botName = selectedBot?.name || "Internal Knowledge GPT";
  const botInitial = botName.charAt(0).toUpperCase();
  const userLabel = user.username || user.email || "User";
  const userInitial = userLabel.charAt(0).toUpperCase();
  const noBots = !botsLoading && !botsError && chatbots.length === 0;
  // The history list leaves out the empty, unsaved chat: "New conversation" already stands for it
  const savedSessions = sessions.filter((s) => s.messages.length > 0 || s.fullThreadId);
  const onEmptyNewChat =
    !!activeSession && activeSession.messages.length === 0 && !activeSession.fullThreadId;
  /** Round icon button inside the ink sidebar (tokens are inverted there by .nav-island) */
  const iconButton = `grid place-items-center size-9 pointer-coarse:size-11 shrink-0 rounded-full text-muted transition-colors hover:bg-surface-2 hover:text-ink ${focusRing}`;
  const sectionLabel = "px-2 text-[11px] font-bold uppercase tracking-[0.08em] text-muted";

  /** The message box; shown in the middle of an empty chat (wide screens) or at the bottom */
  const composer = (
    <>
    <div className="glass flex items-end gap-2 rounded-[28px] pl-5 pr-2.5 py-2.5 transition-shadow focus-within:ring-2 focus-within:ring-accent/30">
      <textarea
        ref={textareaRef}
        rows={1}
        aria-label={`Message ${botName}`}
        value={input}
        onChange={(e) => {
          setInput(e.target.value);
          e.target.style.height = "auto";
          e.target.style.height = `${Math.min(e.target.scrollHeight, 180)}px`;
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            handleSend();
          }
        }}
        placeholder={selectedBotId ? `Ask ${botName}…` : "Select an assistant first"}
        disabled={!selectedBotId}
        className="flex-1 bg-transparent resize-none outline-none text-[15px] pointer-coarse:text-base leading-6 py-2 max-h-[180px] text-ink placeholder:text-muted disabled:cursor-not-allowed"
      />
      {streaming ? (
        <button
          onClick={handleStop}
          className={`grid place-items-center size-10 pointer-coarse:size-11 shrink-0 rounded-full bg-ink text-paper transition-opacity hover:opacity-85 ${focusRing}`}
          aria-label="Stop generating"
          title="Stop (Esc)"
        >
          <Square className="size-3.5 fill-current" />
        </button>
      ) : (
        <button
          onClick={() => handleSend()}
          disabled={!input.trim() || !selectedBotId}
          className={`grid place-items-center size-10 pointer-coarse:size-11 shrink-0 rounded-full bg-accent text-on-accent transition-colors hover:bg-accent-hover disabled:bg-surface-2 disabled:text-muted ${focusRing}`}
          aria-label="Send message"
          title="Send (Enter)"
        >
          <ArrowUp className="size-[18px]" />
        </button>
      )}
    </div>
    <p className="hidden md:pointer-fine:block mt-2 text-center text-xs text-muted">
      <kbd className="font-mono">Enter</kbd> to send · <kbd className="font-mono">Shift+Enter</kbd> for
      a new line · <kbd className="font-mono">Esc</kbd> to stop
    </p>
    </>
  );

  return (
    <div className="stone-bg relative h-dvh flex overflow-clip text-ink">
      {/* Screen-reader announcements for streaming answers and errors */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      {/* Phone/tablet: backdrop behind the sidebar drawer */}
      {!isDesktop && sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/35"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar: a floating ink island, as the portal's rail. Inline column on desktop, drawer below 1024px */}
      <aside
        aria-label="Conversations"
        className={`${
          isDesktop
            ? `relative z-10 ${sidebarOpen ? "w-[288px]" : "w-0"}`
            : `fixed inset-y-0 left-0 z-40 w-[88vw] max-w-[312px] ${
                sidebarOpen ? "translate-x-0" : "-translate-x-full invisible"
              }`
        } shrink-0 overflow-hidden ${
          sidebarAnimate
            ? `${isDesktop ? "transition-[width]" : "transition-transform"} duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]`
            : ""
        }`}
      >
        <div className={`${isDesktop ? "w-[288px] py-4 pl-4" : "w-full p-2"} h-full`}>
          <div className="nav-island h-full flex flex-col rounded-[28px] bg-panel text-ink shadow-[0_20px_32px_-8px_rgba(10,10,30,0.35)]">
            {/* Brand */}
            <div className="flex items-center gap-2.5 px-4 pt-4 pb-3 shrink-0">
              <img src={logoSrc} alt="" className="size-10 rounded-[12px] shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-base font-bold leading-tight tracking-[-0.02em] truncate">QueryClerk</p>
                <p className="text-xs text-muted truncate mt-0.5">Internal Knowledge GPT</p>
              </div>
              <button
                onClick={() => setSidebar(false)}
                className={iconButton}
                aria-label="Close sidebar"
                title={isDesktop ? "Close sidebar (Ctrl+B)" : "Close"}
              >
                {isDesktop ? <PanelLeftClose className="size-4" /> : <X className="size-5" />}
              </button>
            </div>

            <div className="px-3 pt-2 space-y-5 shrink-0">
              <CompanySwitcher user={user} disabled={streaming} />
              <button
                onClick={createNewChat}
                disabled={!selectedBotId}
                title="New conversation (Ctrl+Shift+O)"
                aria-current={onEmptyNewChat ? "page" : undefined}
                className={`w-full h-11 flex items-center justify-center gap-2 rounded-full bg-accent text-on-accent text-sm font-bold transition-colors hover:bg-accent-hover disabled:opacity-50 ${focusRing}`}
              >
                <Plus className="size-4" aria-hidden="true" />
                New conversation
              </button>

              <div>
                <p id="assistant-label" className={`block mb-2 ${sectionLabel}`}>
                  Assistant
                </p>
                <AssistantPicker
                  labelId="assistant-label"
                  bots={chatbots}
                  value={selectedBotId}
                  onChange={setSelectedBotId}
                  disabled={botsLoading || streaming}
                  loading={botsLoading}
                />
                {botsError && (
                  <div role="alert" className="mt-2 flex items-center justify-between gap-2 px-2 text-xs text-danger">
                    <span>Couldn't load assistants.</span>
                    <button
                      type="button"
                      onClick={() => setBotsReload((n) => n + 1)}
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-1 font-semibold underline underline-offset-2 ${focusRing}`}
                    >
                      <RotateCcw className="size-3" aria-hidden="true" />
                      Retry
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Conversation history */}
            <h2 className={`px-5 pt-6 pb-2 shrink-0 ${sectionLabel.replace("px-2 ", "")}`}>Conversations</h2>
            <nav aria-label="Conversation history" className="flex-1 overflow-y-auto px-3 pb-3">
              {threadsLoading ? (
                <div role="status" className="flex items-center gap-2 px-3 py-2 text-sm text-muted">
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  Loading…
                </div>
              ) : threadsError ? (
                <div role="alert" className="px-3 py-2 text-sm space-y-2">
                  <p className="text-danger">Couldn't load your past conversations.</p>
                  <button
                    type="button"
                    onClick={() => setThreadsReload((n) => n + 1)}
                    className={`inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-surface px-3 py-1.5 text-xs font-semibold hover:bg-surface-2 ${focusRing}`}
                  >
                    <RotateCcw className="size-3.5" aria-hidden="true" />
                    Retry
                  </button>
                </div>
              ) : savedSessions.length === 0 ? (
                <p className="px-3 py-2 text-[13px] leading-relaxed text-muted">
                  Your conversations with this assistant will appear here.
                </p>
              ) : (
                <ul className="space-y-0.5">
                  {savedSessions.map((s) => {
                    const isActive = s.id === activeSession?.id;
                    return (
                      <li key={s.id}>
                        <button
                          type="button"
                          onClick={() => selectSession(s.id)}
                          aria-current={isActive ? "page" : undefined}
                          title={s.title}
                          className={`w-full text-left flex items-center gap-3 rounded-full px-3.5 py-2.5 pointer-coarse:py-3 text-[13.5px] transition-colors ${focusRing} ${
                            isActive
                              ? "bg-accent-soft text-accent-ink font-semibold"
                              : "text-muted hover:bg-surface-2 hover:text-ink"
                          }`}
                        >
                          <span className="flex-1 truncate">{s.title}</span>
                          {typeof s.totalMessages === "number" && s.totalMessages > 0 && (
                            <span
                              className={`shrink-0 text-[11px] font-semibold tabular-nums ${isActive ? "opacity-60" : "text-muted"}`}
                              aria-label={`${s.totalMessages} messages`}
                            >
                              {s.totalMessages}
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </nav>

            {/* Account */}
            <div className="shrink-0 px-3 pb-3 pt-2 flex items-center gap-2.5">
              <div
                className="grid place-items-center size-9 shrink-0 rounded-full bg-[#fce4d8] text-[13px] font-bold text-[#b03c10]"
                aria-hidden="true"
              >
                {userInitial}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold truncate">{userLabel}</p>
                <p className="text-xs text-muted truncate">{user.email}</p>
              </div>
              <button
                onClick={() => setDarkMode((d) => !d)}
                className={iconButton}
                aria-label={darkMode ? "Switch to light theme" : "Switch to dark theme"}
                title={darkMode ? "Light theme" : "Dark theme"}
              >
                {darkMode ? <Sun className="size-4" /> : <Moon className="size-4" />}
              </button>
              <button
                onClick={handleLogout}
                className={`${iconButton} hover:text-danger`}
                aria-label="Sign out"
                title="Sign out"
              >
                <LogOut className="size-4" />
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main area */}
      <main className="flex-1 flex flex-col min-w-0 relative">
        <header className="h-16 sm:h-[72px] shrink-0 flex items-center gap-2.5 sm:gap-3 px-3 sm:px-6">
          {!sidebarOpen && (
            <button
              onClick={() => setSidebar(true)}
              className={roundButton}
              aria-label="Open sidebar"
              title="Open sidebar (Ctrl+B)"
            >
              <Menu className="size-[18px]" />
            </button>
          )}
          <div className="min-w-0 flex-1">
            <h1 className="text-base sm:text-lg font-bold leading-tight tracking-[-0.02em] truncate">{botName}</h1>
            {selectedBot?.description && (
              <p className="hidden sm:block text-[13px] leading-tight text-muted truncate mt-0.5">
                {selectedBot.description}
              </p>
            )}
          </div>
          {/* New conversation is one tap away when the sidebar is hidden */}
          {(!sidebarOpen || !isDesktop) && (
            <button
              onClick={createNewChat}
              disabled={!selectedBotId}
              className={roundButton}
              aria-label="New conversation"
              title="New conversation (Ctrl+Shift+O)"
            >
              <SquarePen className="size-[18px]" />
            </button>
          )}
        </header>

        {/* Messages or empty state. overflow-x is clipped: nothing in an answer may push the layout sideways */}
        <div ref={scrollRef} onScroll={handleMessagesScroll} className="flex-1 overflow-y-auto overflow-x-hidden">
          {messagesLoading ? (
            <div role="status" className="h-full flex items-center justify-center gap-2 text-sm text-muted">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              Loading conversation…
            </div>
          ) : activeSession?.loadError ? (
            <div role="alert" className="h-full flex flex-col items-center justify-center gap-3 px-6 text-center">
              <p className="text-sm font-medium text-danger">Couldn't load this conversation.</p>
              <button
                type="button"
                onClick={() => retryLoadMessages(activeSession.id)}
                className={`glass inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold hover:text-accent-ink ${focusRing}`}
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                Retry
              </button>
            </div>
          ) : !activeSession || activeSession.messages.length === 0 ? (
            noBots ? (
              <div className="min-h-full flex flex-col items-center justify-center px-6 pb-[8vh] text-center">
                <h2 className="text-[28px] sm:text-[36px] font-bold leading-[1.1] tracking-[-0.035em]">
                  No assistants yet
                </h2>
                <p className="mt-3 text-[15px] leading-relaxed text-muted max-w-[30rem] text-pretty">
                  Only chatbots created in Internal Knowledge GPT mode appear here.
                  Create one in your dashboard first.
                </p>
              </div>
            ) : (
              /* New chat: a centred greeting, the composer right under it (from 640px), then suggestions */
              <div className="min-h-full flex flex-col items-center justify-center px-4 sm:px-6 py-8 pb-[10vh]">
                <div className="w-full max-w-[48rem] text-center">
                  <h2 className="text-[28px] sm:text-[40px] font-bold leading-[1.08] tracking-[-0.035em] text-balance">
                    Ask {botName} anything
                  </h2>
                  <p className="mt-3 mx-auto text-[15px] leading-relaxed text-muted max-w-[30rem] text-pretty">
                    Answers come from your organization's uploaded documents and knowledge base.
                  </p>

                  {composerCentered && <div className="mt-8 text-left">{composer}</div>}

                  {selectedBotId && (
                    <ul
                      aria-label="Try asking"
                      className={`${composerCentered ? "mt-5" : "mt-8"} flex flex-col sm:flex-row sm:flex-wrap sm:justify-center gap-2`}
                    >
                      {STARTER_PROMPTS.map((prompt) => (
                        <li key={prompt}>
                          <button
                            onClick={() => handleSend(prompt)}
                            disabled={streaming}
                            className={`glass group w-full sm:w-auto text-left inline-flex items-center gap-2 rounded-[18px] sm:rounded-full px-4 py-2.5 min-h-11 text-[13.5px] font-semibold transition-[transform,color] hover:-translate-y-px hover:text-accent-ink disabled:opacity-50 ${focusRing}`}
                          >
                            <span className="flex-1">{prompt}</span>
                            <ArrowRight
                              className="size-3.5 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-accent-ink"
                              aria-hidden="true"
                            />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )
          ) : (
            <div
              role="log"
              aria-label={`Conversation with ${botName}`}
              className="max-w-[48rem] mx-auto px-4 sm:px-6 py-4 sm:py-8 space-y-8"
            >
              {activeSession.messages.map((msg, i) => {
                const isLast = i === activeSession.messages.length - 1;
                const isWriting = streaming && isLast && msg.role === "assistant";
                if (msg.role === "user") {
                  return (
                    <div key={msg.id} className="animate-msg-in flex justify-end">
                      <div className="max-w-[80%] rounded-[22px] bg-surface dark:bg-surface-2 px-4 sm:px-5 py-2.5 text-[15px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] shadow-[0_1px_2px_rgba(22,22,26,0.05)]">
                        {msg.content}
                      </div>
                    </div>
                  );
                }
                // Answers read like a document, as in ChatGPT/Claude: no card, full column width
                return (
                  <article key={msg.id} className="animate-msg-in min-w-0" aria-label={`Answer from ${botName}`}>
                    <p className="mb-2.5 flex items-center gap-2 text-[13px] font-semibold text-muted">
                      <span
                        className="grid place-items-center size-6 shrink-0 rounded-full bg-accent text-on-accent text-[11px] font-bold"
                        aria-hidden="true"
                      >
                        {botInitial}
                      </span>
                      {botName}
                      {isWriting && msg.content && <span className="font-medium text-accent-ink">· writing</span>}
                    </p>

                    {msg.isError ? (
                      <div role="alert" className="rounded-2xl border border-danger/25 bg-danger-soft px-4 py-3">
                        <p className="text-[15px] font-medium text-danger">{msg.content}</p>
                        {msg.errorDetail && msg.errorDetail !== msg.content && (
                          <p className="mt-1.5 font-mono text-xs text-muted [overflow-wrap:anywhere]">{msg.errorDetail}</p>
                        )}
                        <button
                          type="button"
                          onClick={() => handleRetry(msg.id)}
                          disabled={streaming}
                          className={`mt-3 inline-flex items-center gap-1.5 rounded-full bg-surface px-3.5 py-1.5 pointer-coarse:py-2.5 text-sm font-semibold shadow-sm hover:text-accent-ink disabled:opacity-50 ${focusRing}`}
                        >
                          <RotateCcw className="size-3.5" aria-hidden="true" />
                          Retry
                        </button>
                      </div>
                    ) : msg.content ? (
                      <MarkdownRenderer content={msg.content} />
                    ) : (
                      <p role="status" className="flex items-center gap-2 text-[15px] text-muted">
                        Searching documents
                        <span className="writing-caret" aria-hidden="true" />
                      </p>
                    )}

                    {msg.content && !msg.isError && !isWriting && (
                      <div className="mt-2 -ml-2 flex items-center">
                        <button
                          onClick={() => {
                            navigator.clipboard.writeText(msg.content);
                            setCopiedMsgId(msg.id);
                            setTimeout(() => setCopiedMsgId(null), 1500);
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 pointer-coarse:px-3 pointer-coarse:py-3 text-xs font-semibold text-muted transition-colors hover:bg-surface hover:text-ink ${focusRing}`}
                        >
                          {copiedMsgId === msg.id ? (
                            <>
                              <Check className="size-3.5 text-accent-ink" aria-hidden="true" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="size-3.5" aria-hidden="true" />
                              Copy
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {showJumpToLatest && (
          <button
            type="button"
            onClick={jumpToLatest}
            className={`glass absolute left-1/2 -translate-x-1/2 bottom-28 z-10 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold text-ink hover:text-accent-ink ${focusRing}`}
          >
            <ArrowDown className="size-3.5" aria-hidden="true" />
            Jump to latest
          </button>
        )}

        {/* Composer at the bottom once the chat has started (and always on phones) */}
        {!composerCentered && (
          <div className="shrink-0 px-3 sm:px-6 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-5">
            <div className="max-w-[48rem] mx-auto">{composer}</div>
          </div>
        )}
      </main>
    </div>
  );
}
