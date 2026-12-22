/**
 * 429 handling: how long to wait, when the limit actually lifts, and the log
 * line that says so.
 *
 * Every source reads a consumer web API that throttles by account or IP,
 * so a sync that trips a 429 has to back off instead of hammering. Two cases
 * look alike in the response and are not the same thing:
 *
 *  - a short cool-off (seconds): sit it out in-process, doubling the wait each
 *    attempt, and log the clock time the retry fires at;
 *  - a blown quota (minutes to hours, usually declared in `Retry-After` or a
 *    reset header): stop, and tell the human the wall-clock moment the quota
 *    lifts, so they know when running the sync again is worth it.
 *
 * `planRetry` covers both: it prefers whatever reset the server declared and
 * falls back to exponential backoff with jitter, and every plan carries an
 * absolute `resumeAt`, so no log line ever says just "waiting 900s".
 *
 * Moved here once from the *theory CLIs, where it was duplicated verbatim in
 * ten packages. Every source reaches it through caps/http/client.ts.
 */

/** Minimal shape of a fetch Headers object (undici's and the global one both fit). */
export interface HeaderBag {
  get(name: string): string | null | undefined;
}

/** Where a wait came from: the server's word, or our own guess. */
export type RetrySource = 'retry-after' | 'reset-header' | 'backoff';

export interface RetryPlan {
  /** How long to sleep before the next attempt. */
  waitMs: number;
  /** Wall-clock moment the limit lifts (or, for a guess, the retry fires). */
  resumeAt: Date;
  source: RetrySource;
  /** True when the server declared the reset, so `resumeAt` is its word, not our guess. */
  declared: boolean;
}

export interface BackoffOptions {
  /** Wait for attempt 0, before jitter. Default 1s. */
  baseMs?: number;
  /** Cap on a single computed wait. Default 2m. */
  maxMs?: number;
  /** Random fraction added on top of a computed wait, to spread parallel retries. Default 0.25. */
  jitter?: number;
  /** Clock seam, for tests. */
  now?: number;
  /** Randomness seam, for tests. */
  random?: () => number;
}

export interface RetryContext {
  /** What was being fetched: a path or a short label. */
  what: string;
  /** 0-based attempt that just failed. */
  attempt: number;
  /** Total attempts the caller will make, when it has a fixed budget. */
  maxAttempts?: number;
}

const SECOND = 1000;

/** Absolute reset instants (epoch); milliseconds when the number is big enough to be. */
const RESET_AT_HEADERS = ['x-rate-limit-reset', 'x-ratelimit-reset', 'ratelimit-reset-at'];
/** Relative resets, in seconds from now. */
const RESET_AFTER_HEADERS = ['x-ratelimit-reset-after', 'x-rate-limit-reset-after', 'ratelimit-reset'];

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function header(headers: HeaderBag | undefined, name: string): string {
  const value = headers?.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** Exponential backoff: base · 2^attempt, capped, plus up to `jitter` extra. */
export function backoffMs(attempt: number, options: BackoffOptions = {}): number {
  const { baseMs = SECOND, maxMs = 120 * SECOND, jitter = 0.25, random = Math.random } = options;
  const capped = Math.min(baseMs * 2 ** Math.max(0, attempt), maxMs);
  return Math.round(capped * (1 + jitter * random()));
}

/**
 * The reset the server declared, in ms from now, or undefined when it said
 * nothing we understand. Read most-specific first: `Retry-After` (delta
 * seconds or an HTTP date), then absolute reset headers, then reset-after
 * ones. A bare number in an absolute header is read as epoch milliseconds
 * above 1e12, epoch seconds above 1e9, and seconds-from-now below that,
 * which is how these headers differ across the APIs we talk to.
 */
export function parseRateLimitReset(
  headers: HeaderBag | undefined,
  now = Date.now(),
): { waitMs: number; source: RetrySource } | undefined {
  const retryAfter = header(headers, 'retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) return { waitMs: Math.ceil(seconds * SECOND), source: 'retry-after' };
    const at = Date.parse(retryAfter);
    if (!Number.isNaN(at) && at > now) return { waitMs: at - now, source: 'retry-after' };
  }

  for (const name of RESET_AT_HEADERS) {
    const raw = Number(header(headers, name));
    if (!Number.isFinite(raw) || raw <= 0) continue;
    const at = raw > 1e12 ? raw : raw > 1e9 ? raw * SECOND : now + raw * SECOND;
    if (at > now) return { waitMs: at - now, source: 'reset-header' };
  }

  for (const name of RESET_AFTER_HEADERS) {
    const seconds = Number(header(headers, name));
    if (Number.isFinite(seconds) && seconds > 0) return { waitMs: Math.ceil(seconds * SECOND), source: 'reset-header' };
  }

  return undefined;
}

/** What to do about this 429: the server's reset if it gave one, else backoff. */
export function planRetry(options: BackoffOptions & { attempt: number; headers?: HeaderBag }): RetryPlan {
  const now = options.now ?? Date.now();
  const declared = parseRateLimitReset(options.headers, now);
  const waitMs = declared ? declared.waitMs : backoffMs(options.attempt, options);
  return {
    waitMs,
    resumeAt: new Date(now + waitMs),
    source: declared?.source ?? 'backoff',
    declared: Boolean(declared),
  };
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / SECOND));
  if (seconds < 90) return `${seconds}s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)}m`;
  return `${(seconds / 3600).toFixed(1)}h`;
}

/**
 * `15:52:10 local (2026-11-21T04:52:10.000Z)`: the clock the human reads
 * first, the ISO instant for whoever greps the log later. The date comes along
 * when the limit lifts on another day.
 */
export function formatResumeAt(date: Date, now = Date.now()): string {
  const clock = date.toLocaleTimeString('en-GB', { hour12: false });
  const sameDay = date.toDateString() === new Date(now).toDateString();
  const local = sameDay ? clock : `${date.toLocaleDateString('en-CA')} ${clock}`;
  return `${local} local (${date.toISOString()})`;
}

/** The line a tool logs when it decides to wait out a 429. */
export function describeRetry(plan: RetryPlan, context: RetryContext): string {
  const budget = context.maxAttempts ? `/${context.maxAttempts}` : '';
  const how = plan.source === 'backoff'
    ? 'no reset header, backing off'
    : `${plan.source === 'retry-after' ? 'Retry-After' : 'reset header'} says so`;
  return (
    `rate limited (429) on ${context.what}: waiting ${formatDuration(plan.waitMs)}, ` +
    `retrying at ${formatResumeAt(plan.resumeAt)} ` +
    `[attempt ${context.attempt + 1}${budget}, ${how}]`
  );
}

/**
 * The message for a rate limit too far out to sit through: it names the moment
 * the limit lifts, so the human knows when to run the sync again.
 */
export function describeRateLimitStop(plan: RetryPlan, context: { who: string; what: string }): string {
  const lifts = plan.declared ? 'the limit lifts at' : 'retrying is worth it from about';
  return (
    `${context.who} rate limit (429) on ${context.what}: ${lifts} ${formatResumeAt(plan.resumeAt)}, ` +
    `in ${formatDuration(plan.waitMs)}.`
  );
}

/** Log the wait (stderr, so progress on stdout stays readable) and sit it out. */
export async function waitOutRateLimit(
  plan: RetryPlan,
  context: RetryContext & { prefix?: string },
  log: (line: string) => void = (line) => console.error(line),
): Promise<void> {
  log(`${context.prefix ? context.prefix + ' ' : ''}${describeRetry(plan, context)}`);
  await sleep(plan.waitMs);
}
