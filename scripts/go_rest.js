import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Rate } from 'k6/metrics';
import { makeSummary } from './lib/summary.js';

const GO_URL = __ENV.GO_URL || 'http://host.docker.internal:8080';

const chatsLatency = new Trend('latency_chats_list', true);
const loginFail = new Rate('login_failed');

export const options = {
  discardResponseBodies: false,
  scenarios: {
    smoke:   { executor: 'constant-vus', vus: 5, duration: '20s',
               tags: { phase: 'smoke' }, exec: 'happy' },
    average: { executor: 'ramping-vus', startTime: '25s',
               stages: [{ duration: '30s', target: 50 }, { duration: '1m', target: 50 }, { duration: '20s', target: 0 }],
               tags: { phase: 'average' }, exec: 'happy' },
    spike:   { executor: 'ramping-arrival-rate', startTime: '3m', startRate: 50, timeUnit: '1s', preAllocatedVUs: 200, maxVUs: 600,
               stages: [{ duration: '5s', target: 800 }, { duration: '20s', target: 800 }, { duration: '5s', target: 50 }],
               tags: { phase: 'spike' }, exec: 'happy' },
    stress:  { executor: 'ramping-vus', startTime: '3m45s',
               stages: [{ duration: '40s', target: 300 }, { duration: '40s', target: 600 }, { duration: '20s', target: 0 }],
               tags: { phase: 'stress' }, exec: 'happy' },
    abuse:   { executor: 'constant-arrival-rate', startTime: '20s', rate: 30, timeUnit: '1s', duration: '4m', preAllocatedVUs: 30, maxVUs: 60,
               tags: { phase: 'abuse' }, exec: 'abuse' },
  },
  thresholds: {
    'http_req_failed{phase:smoke}':   ['rate<0.01'],
    'http_req_failed{phase:average}': ['rate<0.02'],
    'http_req_duration{phase:average,name:chats/list}': ['p(95)<500'],
    'http_req_duration{phase:smoke}': ['p(95)<200'],
    login_failed: ['rate<0.02'],
  },
};

function login(userId) {
  const res = http.post(
    `${GO_URL}/api/auth/dev-token`,
    JSON.stringify({ userId }),
    { headers: { 'Content-Type': 'application/json' }, tags: { name: 'auth/dev-token' } },
  );
  const ok = res.status === 200;
  loginFail.add(!ok);
  return ok ? res.json('token') : null;
}

export function happy() {
  const uid = 1000 + (__VU % 500);
  const token = login(uid);
  if (!token) { sleep(1); return; }
  const h = { Authorization: `Bearer ${token}` };

  const health = http.get(`${GO_URL}/health`, { tags: { name: 'health' } });
  check(health, { 'health 200': r => r.status === 200 });

  const chats = http.get(`${GO_URL}/api/chats`, { headers: h, tags: { name: 'chats/list' } });
  check(chats, { 'chats 2xx': r => r.status >= 200 && r.status < 300 });
  chatsLatency.add(chats.timings.duration);

  sleep(Math.random() * 1.5);
}

// Corner case: unauthenticated + malformed token requests
export function abuse() {
  const noauth = http.get(`${GO_URL}/api/chats`, { tags: { name: 'abuse/no-auth' } });
  check(noauth, { 'no-auth 401': r => r.status === 401 });

  const bad = http.get(`${GO_URL}/api/chats`, {
    headers: { Authorization: 'Bearer not-a-jwt' },
    tags: { name: 'abuse/bad-token' },
  });
  check(bad, { 'bad-token 401': r => r.status === 401 });

  const huge = http.post(`${GO_URL}/api/auth/dev-token`,
    JSON.stringify({ userId: 1, junk: 'x'.repeat(8192) }),
    { headers: { 'Content-Type': 'application/json' }, tags: { name: 'abuse/big-body' } });
  check(huge, { 'big-body handled': r => r.status < 500 });
}

export const handleSummary = makeSummary('go_rest');
