/* global __ENV, open -- k6 provides these */
/**
 * k6 scenarios for the load test (T6.7), started by perf/load.ts, which prepares the members and
 * passes: API, DATA (the members' tokens and chats, and the proxy secret), RATE (requests a second
 * in all) and DURATION.
 *
 * The mix is perf/load.ts's MIX (in the data file): the deck 35 %, a pass on a deck card 25 % (it
 * loads a deck page first), sending a message 15 %, reading a chat 15 %, the Rishtas list 10 %.
 * Members take turns (so none exceeds its share, nor the API's per-member limits), each request
 * from a synthetic client IP (the web proxy secret lets the API count it per that IP, as for the
 * web app's own server). perf/load.ts expires a share of the pool's decks every 10 s, so deck
 * builds are measured as well as cached decks.
 *
 * Targets (NFR-PERF-01, 02): the deck p95 ≤ 400 ms (and p99 ≤ 800 ms); other reads p95 ≤ 300 ms
 * and p99 ≤ 800 ms; writes p95 ≤ 500 ms; fewer than 1 % of requests failing; no iteration dropped
 * (k6 could not keep the rate) and no swipe skipped. k6 exits non-zero when one is missed.
 */
import http from 'k6/http';
import { check } from 'k6';
import exec from 'k6/execution';
import { Counter } from 'k6/metrics';

const API = __ENV.API;
const RATE = Number(__ENV.RATE);
const DURATION = __ENV.DURATION;
const data = JSON.parse(open(__ENV.DATA));
const MIX = data.mix;
const swipesSkipped = new Counter('swipes_skipped');

const scenario = (fn, share) => ({
  executor: 'constant-arrival-rate',
  exec: fn,
  // Fractions of a request a second become requests a minute, so small runs keep their mix.
  rate: Math.max(1, Math.round(RATE * share * 60)),
  timeUnit: '1m',
  duration: DURATION,
  preAllocatedVUs: Math.max(2, Math.ceil(RATE * share * 2)),
  maxVUs: Math.max(10, Math.ceil(RATE * share * 10)),
});

export const options = {
  scenarios: {
    deck: scenario('deck', MIX.deck),
    swipe: scenario('swipe', MIX.swipe),
    sendMessage: scenario('sendMessage', MIX.sendMessage),
    readMessages: scenario('readMessages', MIX.readMessages),
    matches: scenario('matches', MIX.matches),
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{kind:deck}': ['p(95)<400', 'p(99)<800'],
    'http_req_duration{kind:read}': ['p(95)<300', 'p(99)<800'],
    'http_req_duration{kind:write}': ['p(95)<500'],
    dropped_iterations: ['count==0'],
    swipes_skipped: ['count==0'],
  },
  summaryTrendStats: ['avg', 'p(50)', 'p(95)', 'p(99)', 'max'],
};

/** Members in turn, each scenario starting at its own offset: an even share for every member. */
const OFFSET = { deck: 0, swipe: 1, sendMessage: 2, readMessages: 3, matches: 4 };
const member = () => {
  const n = data.members.length;
  return data.members[(exec.scenario.iterationInTest + OFFSET[exec.scenario.name] * 7) % n];
};
const ip = () =>
  `10.${(exec.vu.idInTest >> 8) & 255}.${exec.vu.idInTest & 255}.${(exec.vu.iterationInScenario % 250) + 1}`;
const uuid = () =>
  'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () =>
    ((Math.random() * 16) | 0).toString(16),
  );

function headers(m, extra = {}) {
  return {
    authorization: `Bearer ${m.token}`,
    'content-type': 'application/json',
    'x-app-platform': 'android',
    'x-app-version': '1.0.0',
    'x-flatrimony-proxy-secret': data.secret,
    'x-flatrimony-client-ip': ip(),
    ...extra,
  };
}

const ok = (res, name) => check(res, { [`${name} 2xx`]: (r) => r.status >= 200 && r.status < 300 });

export function deck() {
  const m = member();
  const res = http.get(`${API}/v1/discover/deck?mode=people&limit=20`, {
    headers: headers(m),
    tags: { name: 'deck', kind: 'deck' },
  });
  ok(res, 'deck');
}

export function swipe() {
  const m = member();
  const page = http.get(`${API}/v1/discover/deck?mode=people&limit=5`, {
    headers: headers(m),
    tags: { name: 'deck_for_swipe', kind: 'deck' },
  });
  const cards = page.status === 200 ? page.json('data') : [];
  if (!cards || cards.length === 0) {
    swipesSkipped.add(1);
    return;
  }
  const card = cards[Math.floor(Math.random() * cards.length)];
  // A pass: likes have a daily limit (50), passes do not; the write path is the same.
  const res = http.post(
    `${API}/v1/swipes`,
    JSON.stringify({ targetUserId: card.person.id, action: 'pass' }),
    {
      headers: headers(m, { 'idempotency-key': uuid() }),
      tags: { name: 'swipe', kind: 'write' },
      // A card another request passed a moment ago answers 409: not a failure of the system.
      responseCallback: http.expectedStatuses({ min: 200, max: 299 }, 409),
    },
  );
  check(res, {
    'swipe 2xx or already swiped': (r) => (r.status >= 200 && r.status < 300) || r.status === 409,
  });
}

export function sendMessage() {
  const m = member();
  const res = http.post(
    `${API}/v1/matches/${m.matchId}/messages`,
    JSON.stringify({
      clientId: uuid(),
      kind: 'text',
      body: 'Is the room still available this month?',
    }),
    {
      headers: headers(m, { 'idempotency-key': uuid() }),
      tags: { name: 'send_message', kind: 'write' },
    },
  );
  ok(res, 'send message');
}

export function readMessages() {
  const m = member();
  const res = http.get(`${API}/v1/matches/${m.matchId}/messages`, {
    headers: headers(m),
    tags: { name: 'read_messages', kind: 'read' },
  });
  ok(res, 'read messages');
}

export function matches() {
  const m = member();
  const res = http.get(`${API}/v1/matches`, {
    headers: headers(m),
    tags: { name: 'matches', kind: 'read' },
  });
  ok(res, 'matches');
}
