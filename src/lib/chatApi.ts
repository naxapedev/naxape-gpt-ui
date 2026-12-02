export function resolveApiBase(override?: string): string {
  const fromQuery =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("apiBase") || ""
      : "";
  const raw =
    override?.trim() ||
    fromQuery.trim() ||
    import.meta.env.VITE_API_BASE ||
    "http://localhost:8002";
  return raw.replace(/\/+$/, "");
}

export const API_BASE = resolveApiBase();

export interface AuthUser {
  id: string;
  email: string;
  username?: string;
  role?: string;
  tenant_id?: string;
}

export interface ChatbotSummary {
  id: string;
  name: string;
  description?: string | null;
  bot_mode?: string | null;
  total_chats?: number;
}

export interface DbThreadSummary {
  thread_id: string;
  total_messages: number;
  title?: string | null;
}

export interface DbMessageItem {
  task_id?: string;
  idx?: number;
  role: "human" | "ai" | string;
  content: string;
}

export interface StreamHandlers {
  onThreadId?: (threadId: string) => void;
  onToken?: (content: string) => void;
  onError?: (message: string) => void;
}

async function parseErrorDetail(res: Response, fallback: string): Promise<string> {
  try {
    const body = await res.json();
    if (typeof body?.detail === "string") return body.detail;
    if (typeof body?.message === "string") return body.message;
  } catch {
    // ignore non-json error body
  }
  return fallback;
}

/**
 * Authenticate with email & password via POST /auth/login (HttpOnly cookie session).
 */
export async function loginWithPassword(
  email: string,
  password: string,
  apiBase?: string
): Promise<AuthUser> {
  const baseUrl = resolveApiBase(apiBase);
  const body = new URLSearchParams({
    username: email.trim(),
    password,
  });

  const res = await fetch(`${baseUrl}/auth/login`, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });

  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, `Login failed (${res.status})`));
  }

  const data = await res.json();
  return data.user as AuthUser;
}

/**
 * Check active session via GET /auth/me. Returns null when not logged in.
 */
export async function fetchCurrentUser(apiBase?: string): Promise<AuthUser | null> {
  const baseUrl = resolveApiBase(apiBase);
  const res = await fetch(`${baseUrl}/auth/me`, {
    method: "GET",
    credentials: "include",
  });
  if (res.status === 401 || res.status === 403) {
    return null;
  }
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, `Session check failed (${res.status})`));
  }
  const data = await res.json();
  return (data?.user ?? data) as AuthUser;
}

/**
 * Sign out and clear HttpOnly session cookie via POST /auth/logout.
 */
export async function logoutSession(apiBase?: string): Promise<void> {
  const baseUrl = resolveApiBase(apiBase);
  await fetch(`${baseUrl}/auth/logout`, {
    method: "POST",
    credentials: "include",
  });
}

/**
 * List chatbots accessible to the authenticated user via GET /chatbots.
 */
export async function fetchChatbots(apiBase?: string): Promise<ChatbotSummary[]> {
  const baseUrl = resolveApiBase(apiBase);
  const res = await fetch(`${baseUrl}/chatbots`, {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, `Failed to load chatbots (${res.status})`));
  }
  const data = await res.json();
  return Array.isArray(data) ? data : data.items || [];
}

/**
 * Fetch conversation threads for a chatbot from PostgreSQL LangGraph memory.
 */
export async function fetchBotThreads(
  chatbotId: string,
  apiBase?: string
): Promise<DbThreadSummary[]> {
  const baseUrl = resolveApiBase(apiBase);
  const res = await fetch(`${baseUrl}/chatbots/${encodeURIComponent(chatbotId)}/threads`, {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, `Failed to load threads (${res.status})`));
  }
  const data = await res.json();
  return Array.isArray(data?.threads) ? data.threads : [];
}

/**
 * Fetch full message history for a specific thread from PostgreSQL LangGraph memory.
 */
export async function fetchThreadMessages(
  threadId: string,
  apiBase?: string
): Promise<DbMessageItem[]> {
  const baseUrl = resolveApiBase(apiBase);
  const res = await fetch(`${baseUrl}/threads/${encodeURIComponent(threadId)}/messages`, {
    method: "GET",
    credentials: "include",
  });
  if (res.status === 404) {
    return [];
  }
  if (!res.ok) {
    throw new Error(await parseErrorDetail(res, `Failed to load messages (${res.status})`));
  }
  const data = await res.json();
  return Array.isArray(data?.messages) ? data.messages : [];
}

/**
 * Stream a message to the backend POST /chat endpoint using the authenticated session cookie.
 */
export async function streamGptChat(
  params: {
    chatbotId: string;
    message: string;
    threadId: string | null;
    apiBase?: string;
  },
  handlers: StreamHandlers,
  signal?: AbortSignal
): Promise<void> {
  const baseUrl = resolveApiBase(params.apiBase);
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/chat`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({
        message: params.message,
        chatbot_id: params.chatbotId,
        thread_id: params.threadId,
      }),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new Error(
      `Cannot reach backend at ${baseUrl}/chat. Check that the Naxape backend is running and VITE_API_BASE is correct.`
    );
  }

  if (!res.ok) {
    const errDetail = await parseErrorDetail(res, `Request failed (${res.status})`);
    throw new Error(errDetail);
  }

  if (!res.body) {
    throw new Error("Empty stream response from server.");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith("data:")) continue;
      const payloadStr = line.slice(5).trim();
      if (!payloadStr || payloadStr === "[DONE]") continue;

      try {
        const payload = JSON.parse(payloadStr);
        if (payload.thread_id && handlers.onThreadId) {
          handlers.onThreadId(String(payload.thread_id));
        }
        if (typeof payload.token === "string" && handlers.onToken) {
          handlers.onToken(payload.token);
        }
        if (typeof payload.error === "string" && handlers.onError) {
          handlers.onError(payload.error);
        }
      } catch {
        // Ignore partial or non-JSON SSE lines
      }
    }
  }
}
