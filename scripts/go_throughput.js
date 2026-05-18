// Throughput test для Go REST: без sleep, цель — выжать из сервиса
// максимальный RPS и найти точку насыщения. Логин делается один раз
// в setup, далее VU гонит подряд защищённые запросы.
import http from 'k6/http';
import { check } from 'k6';
import { Trend } from 'k6/metrics';
import { makeSummary } from './lib/summary.js';

const GO_URL = __ENV.GO_URL || 'http://host.docker.internal:8080';

const chatsLatency = new Trend('latency_chats_list', true);

export const options = {
  scenarios: {
    throughput: {
      executor: 'ramping-vus',
      startVUs: 50,
      stages: [
        { duration: '20s', target: 100 },
        { duration: '20s', target: 250 },
        { duration: '20s', target: 500 },
        { duration: '20s', target: 1000 },
        { duration: '20s', target: 1000 },
        { duration: '10s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    'http_req_failed':   ['rate<0.02'],
    'http_req_duration': ['p(95)<500', 'p(99)<1500'],
  },
};

function login(userId) {
  const res = http.post(`${GO_URL}/api/auth/dev-token`,
    JSON.stringify({ userId }),
    { headers: { 'Content-Type': 'application/json' } });
  return res.status === 200 ? res.json('token') : null;
}

export function setup() {
  const token = login(1);
  return { token };
}

export default function (data) {
  if (!data.token) return;
  const h = { Authorization: `Bearer ${data.token}` };

  const r1 = http.get(`${GO_URL}/health`, { tags: { name: 'health' } });
  check(r1, { 'health 200': r => r.status === 200 });

  const r2 = http.get(`${GO_URL}/api/chats`,
    { headers: h, tags: { name: 'chats/list' } });
  check(r2, { 'chats 2xx': r => r.status >= 200 && r.status < 300 });
  chatsLatency.add(r2.timings.duration);
}

export const handleSummary = makeSummary('go_throughput');
