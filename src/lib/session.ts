import { resolveApiBase } from "./chatApi";

// The session token (HttpOnly cookie) is short-lived. It is renewed shortly before it ends, or when a
// request is answered with 401. Same behaviour as naxape-chat-core/src/lib/api/client.ts.
const REFRESH_EARLY_MS = 60_000;
let endsAt: number | null = null; // unknown until the server told us
let refreshing: Promise<Response | null> | null = null;

export const SESSION_ENDED_EVENT = "gpt:session-ended";

/** Remember how long the session lasts, from any answer that says so. */
export function noteSession(body: unknown): void {
  const seconds = (body as { session_expires_in?: unknown } | null)?.session_expires_in;
  if (typeof seconds === "number") endsAt = Date.now() + seconds * 1000;
}

/** Resolves to the server's answer, or null when it could not be reached. */
function refresh(): Promise<Response | null> {
  refreshing ??= fetch(`${resolveApiBase()}/auth/refresh`, { method: "POST", credentials: "include" })
    .then(async (res) => {
      if (res.ok) noteSession(await res.clone().json());
      else if (res.status === 401) endsAt = null;
      return res;
    })
    .catch(() => null)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

/** Wait for a running refresh, so its answer can't arrive after a sign-out. */
export async function settleSession(): Promise<void> {
  await refreshing;
  endsAt = null;
}

/** `fetch` for our backend: sends the session cookie and keeps the session fresh. */
export async function apiFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const options: RequestInit = { ...init, credentials: "include" };
  if (refreshing || (endsAt !== null && endsAt - Date.now() < REFRESH_EARLY_MS)) await refresh();
  const res = await fetch(url, options);
  if (res.status !== 401) return res;

  // 401 = the request was not carried out, so it is safe to send it again.
  const refreshed = await refresh();
  if (refreshed?.ok) return fetch(url, options);
  if (refreshed && refreshed.status < 500) {
    window.dispatchEvent(new Event(SESSION_ENDED_EVENT));
    return res;
  }
  // The session could not be checked right now: report that instead of signing the user out.
  return new Response(
    JSON.stringify({ detail: "The server is temporarily unavailable. Please try again in a few minutes." }),
    { status: 503, headers: { "Content-Type": "application/json" } }
  );
}
