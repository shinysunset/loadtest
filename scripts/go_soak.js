// Soak test: умеренная постоянная нагрузка на длительном промежутке.
// Цель — выявить деградацию во времени, утечки памяти, накопление ошибок.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Rate } from 'k6/metrics';
import { makeSummary } from './lib/summary.js';

const GO_URL = __ENV.GO_URL || 'http://host.docker.internal:8080';

const chatsLatency = new Trend('latency_chats_list', true);
const loginFail = new Rate('login_failed');

export const options = {
  scenarios: {
    soak: {
      executor: 'constant-vus',
      vus: 40,
      duration: '5m',
      tags: { phase: 'soak' },
    },
  },
  thresholds: {
    'http_req_failed':   ['rate<0.01'],
    'http_req_duration': ['p(95)<200', 'p(99)<500'],
    login_failed:        ['rate<0.01'],
  },
};

function login(userId) {
  const res = http.post(`${GO_URL}/api/auth/dev-token`,
    JSON.stringify({ userId }),
    { headers: { 'Content-Type': 'application/json' }, tags: { name: 'auth/dev-token' } });
  const ok = res.status === 200;
  loginFail.add(!ok);
  return ok ? res.json('token') : null;
}

export default function () {
  const uid = 1000 + (__VU % 200);
  const token = login(uid);
  if (!token) { sleep(1); return; }
  const h = { Authorization: `Bearer ${token}` };

  http.get(`${GO_URL}/health`, { tags: { name: 'health' } });
  const chats = http.get(`${GO_URL}/api/chats`, { headers: h, tags: { name: 'chats/list' } });
  check(chats, { 'chats 2xx': r => r.status >= 200 && r.status < 300 });
  chatsLatency.add(chats.timings.duration);

  sleep(1);
}

export const handleSummary = makeSummary('go_soak');
