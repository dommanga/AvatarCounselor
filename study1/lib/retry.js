// Retry with exponential backoff for calls to external services (ElevenLabs, OpenAI).
// Retried: 429 (rate limit), 408, 5xx, timeouts and connection errors. Not retried: other 4xx (a bad key or request does not
// heal), and errors flagged noRetry. A Retry-After header is honoured, capped so the retries still fit the function's time.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const isTransientStatus = (status) => status === 429 || status === 408 || status >= 500;

// Retry-After: seconds or an HTTP date; retry-after-ms (OpenAI) in milliseconds. -> ms or null
export function retryAfterMs(headers) {
  const get = (k) => (typeof headers?.get === "function" ? headers.get(k) : headers?.[k]);
  const ms = Number(get("retry-after-ms"));
  if (Number.isFinite(ms) && ms >= 0 && get("retry-after-ms") != null) return ms;
  const v = get("retry-after");
  if (v == null) return null;
  const s = Number(v);
  if (Number.isFinite(s)) return Math.max(0, s * 1000);
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : Math.max(0, t - Date.now());
}

// An HTTP error for withRetries: carries the status (decides whether to retry) and the server's wait hint.
export function httpError(message, status, headers) {
  return Object.assign(new Error(message), { status, retryAfterMs: retryAfterMs(headers), noRetry: !isTransientStatus(status) });
}

// Runs fn up to 1 + retries times. delays[i] = wait before retry i+1 (the last one repeats). -> { value, attempts } (throws the last error with .attempts)
export async function withRetries(fn, { retries, delays, retryAfterCapMs = 3000 }) {
  let last, attempt = 0;
  while (attempt <= retries) {
    attempt++;
    try { return { value: await fn(attempt), attempts: attempt }; } catch (e) {
      last = e;
      if (e?.noRetry || attempt > retries) break;
      const scheduled = delays[Math.min(attempt - 1, delays.length - 1)];
      await sleep(Math.max(scheduled, Math.min(e?.retryAfterMs ?? 0, retryAfterCapMs)));
    }
  }
  throw Object.assign(last instanceof Error ? last : new Error(String(last)), { attempts: attempt });
}
