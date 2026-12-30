import { apiFetch, noteSession, settleSession } from "./session";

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
  /** Shared login only: the company this session is in. */
  company_id?: string | null;
  company_name?: string | null;
}

export interface CompanyChoice {
  company_id: string;
  name: string | null;
  /** `pending` needs its emailed code first; `unavailable` can't be opened. */
  status: "active" | "pending" | "unavailable";
}

export interface CompanyList {
  companies: CompanyChoice[];
  current_company_id: string | null;
}

export interface LoginResult {
  /** Null when a company must be chosen before the user is signed in. */
  user: AuthUser | null;
  companies: CompanyChoice[];
}

/** An error answer whose machine-readable `code` matters to the caller. */
export class ApiError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "ApiError";
  }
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
    if (typeof body?.detail?.message === "string") return body.detail.message;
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
): Promise<LoginResult> {
  const baseUrl = resolveApiBase(apiBase);
  const body = new URLSearchParams({
    username: email.trim(),
    password,
  });

  const res = await apiFetch(`${baseUrl}/auth/login`, {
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
  noteSession(data);
  return { user: data.user ?? null, companies: data.companies ?? [] };
}

async function postAuth(path: string, payload: object): Promise<any> {
  const res = await apiFetch(`${resolveApiBase()}/auth/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = body?.detail;
    throw new ApiError(
      (typeof detail === "string" ? detail : detail?.message) || `Request failed (${res.status})`,
      detail?.code ?? ""
    );
  }
  noteSession(body);
  return body;
}

/** Companies of the signed-in user, via GET /auth/companies. */
export async function fetchCompanies(): Promise<CompanyList> {
  const res = await apiFetch(`${resolveApiBase()}/auth/companies`);
  if (!res.ok) throw new Error(await parseErrorDetail(res, `Failed to load companies (${res.status})`));
  return res.json();
}

/** Move this session to another company. The server checks access every time. */
export async function switchCompany(companyId: string): Promise<AuthUser> {
  const body = await postAuth("switch-company", { company_id: companyId });
  if (!body?.user) throw new Error("Couldn't open this company. Try again.");
  return body.user;
}

export async function verifyCompanyCode(email: string, companyId: string, otp: string): Promise<void> {
  await postAuth("verify-otp", { email, company_id: companyId, otp });
}

/** Returns the server's message. */
export async function resendCompanyCode(email: string, companyId: string): Promise<string> {
  return (await postAuth("resend-otp", { email, company_id: companyId }))?.message ?? "Code sent.";
}

/**
 * Check active session via GET /auth/me. Returns null when not logged in.
 */
export async function fetchCurrentUser(apiBase?: string): Promise<AuthUser | null> {
  const baseUrl = resolveApiBase(apiBase);
  const res = await apiFetch(`${baseUrl}/auth/me`, {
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
  noteSession(data);
  return (data?.user ?? data) as AuthUser;
}

/**
 * Sign out and clear HttpOnly session cookie via POST /auth/logout.
 */
export async function logoutSession(apiBase?: string): Promise<void> {
  const baseUrl = resolveApiBase(apiBase);
  await settleSession();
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
  const res = await apiFetch(`${baseUrl}/chatbots`, {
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
  const res = await apiFetch(`${baseUrl}/chatbots/${encodeURIComponent(chatbotId)}/threads`, {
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
  const res = await apiFetch(`${baseUrl}/threads/${encodeURIComponent(threadId)}/messages`, {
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
    res = await apiFetch(`${baseUrl}/chat`, {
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
