import test from 'node:test';
import assert from 'node:assert/strict';
import {
  backoffMs, describeRateLimitStop, describeRetry, formatDuration, formatResumeAt, parseRateLimitReset, planRetry,
} from '../src/caps/http/rate-limit.ts';

const headers = (values: Record<string, string>) => ({
  get: (name: string) => values[name.toLowerCase()] ?? null,
});

const NOW = Date.parse('2026-11-21T04:52:00.000Z');

test('backoff doubles per attempt and caps', () => {
  const opts = { baseMs: 5_000, maxMs: 60_000, jitter: 0, random: () => 0 };
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((a) => backoffMs(a, opts)), [5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
});

test('backoff adds at most the jitter fraction', () => {
  assert.equal(backoffMs(0, { baseMs: 1_000, jitter: 0.25, random: () => 1 }), 1_250);
  assert.equal(backoffMs(0, { baseMs: 1_000, jitter: 0.25, random: () => 0 }), 1_000);
});

test('Retry-After is read as delta seconds or an HTTP date', () => {
  assert.deepEqual(parseRateLimitReset(headers({ 'retry-after': '30' }), NOW), { waitMs: 30_000, source: 'retry-after' });
  assert.deepEqual(
    parseRateLimitReset(headers({ 'retry-after': 'Sat, 21 Nov 2026 04:53:00 GMT' }), NOW),
    { waitMs: 60_000, source: 'retry-after' },
  );
});

test('reset headers are read as epoch seconds, epoch ms, or seconds from now', () => {
  assert.deepEqual(
    parseRateLimitReset(headers({ 'x-rate-limit-reset': String(NOW / 1000 + 120) }), NOW),
    { waitMs: 120_000, source: 'reset-header' },
  );
  assert.deepEqual(
    parseRateLimitReset(headers({ 'x-ratelimit-reset': String(NOW + 90_000) }), NOW),
    { waitMs: 90_000, source: 'reset-header' },
  );
  assert.deepEqual(
    parseRateLimitReset(headers({ 'ratelimit-reset': '45' }), NOW),
    { waitMs: 45_000, source: 'reset-header' },
  );
});

test('a reset already in the past, or an unparseable one, declares nothing', () => {
  assert.equal(parseRateLimitReset(headers({ 'x-rate-limit-reset': String(NOW / 1000 - 600) }), NOW), undefined);
  assert.equal(parseRateLimitReset(headers({ 'retry-after': 'soon' }), NOW), undefined);
  assert.equal(parseRateLimitReset(undefined, NOW), undefined);
});

test('a plan carries the wall-clock moment the limit lifts', () => {
  const declared = planRetry({ attempt: 0, headers: headers({ 'retry-after': '900' }), now: NOW });
  assert.equal(declared.declared, true);
  assert.equal(declared.source, 'retry-after');
  assert.equal(declared.resumeAt.toISOString(), '2026-11-21T05:07:00.000Z');

  const guessed = planRetry({ attempt: 2, now: NOW, baseMs: 5_000, jitter: 0, random: () => 0 });
  assert.equal(guessed.declared, false);
  assert.equal(guessed.source, 'backoff');
  assert.equal(guessed.waitMs, 20_000);
  assert.equal(guessed.resumeAt.toISOString(), '2026-11-21T04:52:20.000Z');
});

test('formatted durations stay short', () => {
  assert.equal(formatDuration(30_000), '30s');
  assert.equal(formatDuration(600_000), '10m');
  assert.equal(formatDuration(84_600_000), '23.5h');
});

test('a resume timestamp always carries the ISO instant', () => {
  const at = new Date('2026-11-22T04:10:00.000Z');
  const line = formatResumeAt(at, NOW);
  assert.match(line, /2026-11-22T04:10:00\.000Z/);
  // Lifting on another day brings the date along with the clock.
  assert.match(line, /2026-11-22 /);
  assert.match(formatResumeAt(new Date(NOW + 60_000), NOW), /^\d{2}:\d{2}:\d{2} local \(/);
});

test('log lines name the wait, the moment, and where the number came from', () => {
  const plan = planRetry({ attempt: 0, headers: headers({ 'retry-after': '60' }), now: NOW });
  const line = describeRetry(plan, { what: '/me/tracks', attempt: 0, maxAttempts: 5 });
  assert.match(line, /rate limited \(429\) on \/me\/tracks/);
  assert.match(line, /waiting 60s/);
  assert.match(line, /2026-11-21T04:53:00\.000Z/);
  assert.match(line, /attempt 1\/5, Retry-After says so/);

  const guessed = describeRetry(
    planRetry({ attempt: 1, now: NOW, baseMs: 5_000, jitter: 0, random: () => 0 }),
    { what: '/items', attempt: 1 },
  );
  assert.match(guessed, /no reset header, backing off/);
});

test('the stop message says when the limit lifts', () => {
  const plan = planRetry({ attempt: 0, headers: headers({ 'retry-after': '3600' }), now: NOW });
  const message = describeRateLimitStop(plan, { who: 'LinkedIn', what: '/voyager/api/graphql' });
  assert.match(message, /LinkedIn rate limit \(429\) on \/voyager\/api\/graphql/);
  assert.match(message, /the limit lifts at .*2026-11-21T05:52:00\.000Z/);
  assert.match(message, /in 60m/);
});
