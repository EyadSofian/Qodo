/**
 * Qodo Chat — HTTP client.
 *
 * Self-contained (no import from the workspace) so the same code runs inside
 * Qodo and in the standalone build. Both serve the API at `/api/chat` on the
 * page's own origin, which keeps cookies first-party and CORS out of it.
 */

export const CHAT_API = '/api/chat';

export class ChatApiError extends Error {
  status: number;
  code: string;
  details: unknown;
  constructor(status: number, code: string, details?: unknown) {
    super(code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type UnauthorizedListener = () => void;
const unauthorized = new Set<UnauthorizedListener>();
export function onChatUnauthorized(listener: UnauthorizedListener) {
  unauthorized.add(listener);
  return () => {
    unauthorized.delete(listener);
  };
}

/**
 * How the page is open — the Home Screen / installed app or a browser tab —
 * sent with every request so the server's session log (sessionEvents.js) can
 * tell an iPhone Home Screen app from iPhone Safari.
 */
export function displayMode(): 'standalone' | 'browser' {
  try {
    const nav = navigator as Navigator & { standalone?: boolean };
    if (nav.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches || window.matchMedia?.('(display-mode: fullscreen)').matches) return 'standalone';
  } catch {
    /* older browsers */
  }
  return 'browser';
}

/** When a request last went through with a live session (for the drop report). */
let lastOk = 0;
export const lastSessionOk = () => lastOk;

type DropReporter = (info: { path: string; sinceMs: number | null; confirmed: boolean }) => void;
let reportDrop: DropReporter | null = null;
/** The standalone app reports each time the server refuses a session it had (see main.tsx). */
export function setDropReporter(reporter: DropReporter | null) {
  reportDrop = reporter;
}

/**
 * A 401 in the middle of using the app is checked once more before anyone is
 * sent to the login screen: one stray refusal (a request racing a deploy, a
 * proxy hiccup) used to sign people out. Only a second 401 on a fresh check
 * means the session is really gone.
 */
let confirming: Promise<boolean> | null = null;
function confirmSignedOut(path: string) {
  confirming ??= (async () => {
    const since = lastOk ? Date.now() - lastOk : null;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    let gone = false;
    try {
      const check = await fetch(`${CHAT_API}/unread`, { credentials: 'same-origin', headers: { 'x-qc-display': displayMode() }, cache: 'no-store' });
      gone = check.status === 401;
      if (check.ok) lastOk = Date.now();
    } catch {
      gone = false; // offline is not signed out
    }
    reportDrop?.({ path, sinceMs: since, confirmed: gone });
    return gone;
  })().finally(() => {
    setTimeout(() => {
      confirming = null;
    }, 3000);
  });
  return confirming;
}

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${CHAT_API}${path}`, {
      method,
      credentials: 'same-origin',
      headers: { 'x-qc-display': displayMode(), ...(document.visibilityState === 'visible' ? { 'x-qodo-visible': '1' } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error;
    throw new ChatApiError(0, 'network_error');
  }
  let payload: Record<string, unknown> = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/auth/')) {
      // Signed in a moment ago: make sure before showing the login screen.
      if (lastOk) {
        confirmSignedOut(path).then((gone) => {
          if (gone) {
            lastOk = 0;
            unauthorized.forEach((listener) => listener());
          }
        });
      } else {
        unauthorized.forEach((listener) => listener());
      }
    }
    throw new ChatApiError(response.status, String(payload.error ?? `http_${response.status}`), payload.details);
  }
  if (!path.startsWith('/auth/')) lastOk = Date.now();
  return payload as T;
}

export const chatApi = {
  get: <T>(path: string, signal?: AbortSignal) => request<T>('GET', path, undefined, signal),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  del: <T>(path: string) => request<T>('DELETE', path),
};

export const fileUrl = (fileId: string, download = false) =>
  `${CHAT_API}/files/${encodeURIComponent(fileId)}${download ? '?download=1' : ''}`;

/** Upload with progress. fetch() still cannot report upload progress, XHR can. */
export function uploadFile(
  conversationId: string,
  file: File,
  onProgress: (fraction: number) => void
): { promise: Promise<import('./types').ChatFile>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<import('./types').ChatFile>((resolve, reject) => {
    xhr.open('POST', `${CHAT_API}/conversations/${encodeURIComponent(conversationId)}/files`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name));
    xhr.setRequestHeader('x-file-type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(xhr.responseText || '{}');
      } catch {
        payload = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(payload.file as import('./types').ChatFile);
      else reject(new ChatApiError(xhr.status, String(payload.error ?? `http_${xhr.status}`)));
    };
    xhr.onerror = () => reject(new ChatApiError(0, 'network_error'));
    xhr.onabort = () => reject(new ChatApiError(0, 'aborted'));
    xhr.send(file);
  });
  return { promise, abort: () => xhr.abort() };
}
