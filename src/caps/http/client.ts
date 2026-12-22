/**
 * The only way a source talks to the network. It applies the source's auth,
 * paces requests, waits out short 429s, stops on long ones, retries 5xx and
 * transport errors, refreshes auth once on 401/403, and spots Cloudflare
 * challenges. Every *theory API client re-implemented this loop by hand.
 */
import type { AuthEnv, AuthStrategy } from '../auth/types.ts';
import { AuthRequiredError } from '../auth/types.ts';
import { backoffMs, describeRateLimitStop, planRetry, sleep, waitOutRateLimit, type RetryPlan } from './rate-limit.ts';

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export class HttpError extends Error {
  constructor(readonly status: number, readonly url: string, readonly body: string) {
    super(`HTTP ${status} on ${url}: ${body.slice(0, 200)}`);
    this.name = 'HttpError';
  }
}

/** A 429 too long to sit through. `resumeAt` is when the service will talk to us again. */
export class RateLimitedError extends Error {
  readonly resumeAt: Date;
  constructor(who: string, what: string, readonly plan: RetryPlan) {
    super(describeRateLimitStop(plan, { who, what }));
    this.name = 'RateLimitedError';
    this.resumeAt = plan.resumeAt;
  }
}

export interface HttpClientOptions {
  who: string;
  baseUrl?: string;
  auth: AuthStrategy;
  authEnv: AuthEnv;
  /** Default headers (user-agent, referer, accept). */
  headers?: Record<string, string>;
  minIntervalMs?: number;
  maxRateLimitWaitMs?: number;
  maxAttempts?: number;
  signal?: AbortSignal;
  fetch?: FetchFn;
  log?: (line: string) => void;
}

export interface RequestOptions extends Omit<RequestInit, 'headers'> {
  headers?: Record<string, string>;
  /** Statuses returned to the caller instead of thrown. */
  allow?: number[];
}

export interface HttpClient {
  request(path: string, init?: RequestOptions): Promise<Response>;
  json<T = unknown>(path: string, init?: RequestOptions): Promise<T>;
  text(path: string, init?: RequestOptions): Promise<string>;
  /** Count of requests made, for budgets. */
  readonly requests: number;
}

export function isCloudflareChallenge(status: number, headers: Headers, body: string): boolean {
  if (headers.get('cf-mitigated') === 'challenge') return true;
  return (status === 403 || status === 503) && /just a moment|cf-chl|challenge-platform|__cf_chl/i.test(body);
}

export function createHttpClient(opts: HttpClientOptions): HttpClient {
  const doFetch: FetchFn = opts.fetch ?? ((input, init) => fetch(input, init));
  const maxAttempts = opts.maxAttempts ?? 5;
  const maxWait = opts.maxRateLimitWaitMs ?? 120_000;
  const log = opts.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  let last = 0;
  let count = 0;

  async function pace() {
    const gap = (opts.minIntervalMs ?? 0) - (Date.now() - last);
    if (gap > 0) await sleep(gap);
    last = Date.now();
  }

  async function request(path: string, init: RequestOptions = {}): Promise<Response> {
    const url = path.startsWith('http') ? path : `${opts.baseUrl ?? ''}${path}`;
    const what = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    let refreshed = false;
    let rateWaits = 0;
    let lastError: Error | undefined;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (opts.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      await pace();
      const headers = { ...opts.headers, ...(await opts.auth.headers(opts.authEnv)), ...init.headers };
      let res: Response;
      try {
        count++;
        res = await doFetch(url, { ...init, headers, signal: init.signal ?? opts.signal });
      } catch (err) {
        // Aborts and errors marked fatal (a cassette miss) are not transport hiccups.
        if ((err as Error).name === 'AbortError' || (err as { fatal?: boolean }).fatal) throw err;
        lastError = err as Error;
        await sleep(backoffMs(attempt, { baseMs: 500, maxMs: 15_000 }));
        continue;
      }
      if (init.allow?.includes(res.status)) return res;
      if (res.status === 429) {
        const plan = planRetry({ attempt: rateWaits++, headers: res.headers, baseMs: 5_000, maxMs: maxWait });
        if (plan.waitMs > maxWait || attempt + 1 >= maxAttempts) throw new RateLimitedError(opts.who, what, plan);
        await waitOutRateLimit(plan, { prefix: `[${opts.authEnv.source}]`, what, attempt, maxAttempts }, log);
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        const body = await res.text();
        if (isCloudflareChallenge(res.status, res.headers, body)) {
          throw new AuthRequiredError(`${opts.who} answered with a Cloudflare challenge.`, `open ${opts.baseUrl ?? url} in your browser, pass the check, then retry`);
        }
        if (!refreshed && opts.auth.refresh && (await opts.auth.refresh(opts.authEnv))) {
          refreshed = true;
          continue;
        }
        if (res.status === 401 || /auth|login|session|permission/i.test(body.slice(0, 500))) {
          throw new AuthRequiredError(`${opts.who} rejected the session (HTTP ${res.status}).`, `run \`keep auth ${opts.authEnv.source}\``);
        }
        throw new HttpError(res.status, url, body);
      }
      if (res.status >= 500) {
        lastError = new HttpError(res.status, url, await res.text());
        await sleep(backoffMs(attempt, { maxMs: 30_000 }));
        continue;
      }
      if (!res.ok) throw new HttpError(res.status, url, await res.text());
      return res;
    }
    throw lastError ?? new Error(`${opts.who}: ${what} failed after ${maxAttempts} attempts`);
  }

  return {
    request,
    async json<T>(path: string, init?: RequestOptions) {
      const res = await request(path, { ...init, headers: { accept: 'application/json', ...init?.headers } });
      const body = await res.text();
      try {
        return JSON.parse(body) as T;
      } catch {
        throw new HttpError(res.status, path, `not JSON: ${body.slice(0, 120)}`);
      }
    },
    async text(path: string, init?: RequestOptions) {
      return (await request(path, init)).text();
    },
    get requests() {
      return count;
    },
  };
}
