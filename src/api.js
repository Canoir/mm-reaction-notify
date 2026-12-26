import { PLUGIN_ID } from "./config.js";

export function getBasePath() {
  if (typeof window === "undefined") {
    return "";
  }
  const raw = typeof window.basename === "string" ? window.basename : "";
  return raw.replace(/\/+$/, "");
}

export function isSafeInternalPermalink(permalink) {
  if (typeof permalink !== "string") {
    return false;
  }
  const trimmed = permalink.trim();
  // Require a single leading slash; reject protocol-relative ("//...") and backslash ("/\...") paths.
  return /^\/(?!\/|\\)/.test(trimmed);
}

export function navigateToPermalink(permalink, basePath = getBasePath()) {
  if (!isSafeInternalPermalink(permalink)) {
    return false;
  }
  const safePath = permalink.trim();
  if (typeof window !== "undefined" && window.WebappUtils?.browserHistory?.push) {
    window.WebappUtils.browserHistory.push(safePath);
    return true;
  }
  if (typeof window !== "undefined") {
    const safeBase = String(basePath || "").replace(/\/+$/, "");
    const target =
      safeBase && !safePath.startsWith(`${safeBase}/`) && safePath !== safeBase
        ? `${safeBase}${safePath}`
        : safePath;
    window.location.assign(target);
    return true;
  }
  return false;
}

function pluginUrl(path) {
  return `${getBasePath()}/plugins/${PLUGIN_ID}${path}`;
}

export class ApiError extends Error {
  constructor(message, { status = 0, retryable = false, retryAfterSec = 0 } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryable = retryable;
    this.retryAfterSec = retryAfterSec;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function readCsrfToken(doc = typeof document !== "undefined" ? document : null) {
  const rawCookie = doc && typeof doc.cookie === "string" ? doc.cookie : "";
  if (!rawCookie) {
    return "";
  }
  const parts = rawCookie.split(";");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) {
      continue;
    }
    const key = part.slice(0, eqIdx).trim();
    if (key !== "MMCSRF") {
      continue;
    }
    const val = part.slice(eqIdx + 1).trim();
    if (!val) {
      return "";
    }
    try {
      return decodeURIComponent(val);
    } catch {
      return val;
    }
  }
  return "";
}

export async function requestJson(url, options = {}, deps = {}) {
  const fetchFn = deps.fetch || globalThis.fetch;
  if (typeof fetchFn !== "function") {
    throw new ApiError("Network client unavailable", { status: 0, retryable: false });
  }
  const method = String(options.method || "GET").toUpperCase();
  const isRead = method === "GET";
  const maxRetries = isRead ? (deps.maxRetries ?? 2) : 0;
  const delayFn = deps.delay || sleep;

  const headers = {
    Accept: "application/json",
    "X-Requested-With": "XMLHttpRequest",
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(options.headers || {}),
  };
  const hasCsrfHeader = Object.keys(headers).some((k) => k.toLowerCase() === "x-csrf-token");
  if (!isRead && method !== "HEAD" && !hasCsrfHeader) {
    const cookieDoc = deps.document !== undefined ? deps.document : (typeof document !== "undefined" ? document : null);
    const csrf = readCsrfToken(cookieDoc);
    if (csrf) {
      headers["X-CSRF-Token"] = csrf;
    }
  }

  let lastError = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const resp = await fetchFn(url, {
        ...options,
        method,
        headers,
        credentials: "same-origin",
      });

      if (resp.ok) {
        return await resp.json();
      }

      const status = resp.status;
      const retryAfterRaw = resp.headers?.get?.("Retry-After");
      const retryAfterSec = retryAfterRaw ? Math.max(1, parseInt(retryAfterRaw, 10) || 0) : 0;
      const retryable = status === 429 || status >= 500;
      let errMsg = `Request failed (${status})`;
      if (status === 401) {
        errMsg = "Sign in to Mattermost to view reaction notifications.";
      } else if (status === 403) {
        errMsg = "You do not have permission to perform this action.";
      } else if (status === 429) {
        errMsg = retryAfterSec
          ? `Rate limited. Try again in ${retryAfterSec}s.`
          : "Too many requests. Try again shortly.";
      } else if (status >= 500) {
        errMsg = "Server could not load reaction notifications. Retry in a moment.";
      }

      lastError = new ApiError(errMsg, { status, retryable, retryAfterSec });
      if (!isRead || !retryable || attempt >= maxRetries) {
        throw lastError;
      }
      const waitMs = retryAfterSec ? retryAfterSec * 1000 : 300 * (attempt + 1);
      await delayFn(waitMs);
    } catch (err) {
      if (err instanceof ApiError) {
        throw err;
      }
      lastError = new ApiError("Network unavailable. Check your connection and retry.", {
        status: 0,
        retryable: true,
      });
      if (!isRead || attempt >= maxRetries) {
        throw lastError;
      }
      await delayFn(300 * (attempt + 1));
    }
  }
  throw lastError;
}

export function createApiClient(deps = {}) {
  return {
    getInbox: () => requestJson(pluginUrl("/api/v1/inbox"), { method: "GET" }, deps),
    markRead: ({ id = "", all = false } = {}) =>
      requestJson(
        pluginUrl("/api/v1/inbox/read"),
        { method: "POST", body: JSON.stringify({ id, all }) },
        deps,
      ),
    clearInbox: () =>
      requestJson(pluginUrl("/api/v1/inbox/clear"), { method: "POST", body: "{}" }, deps),
    sendTest: () =>
      requestJson(pluginUrl("/api/v1/inbox/test"), { method: "POST", body: "{}" }, deps),
  };
}
