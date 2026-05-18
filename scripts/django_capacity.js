// Capacity / breakpoint test: медленно растёт нагрузка до тех пор,
// пока error rate не превысит 5% или p95 не уйдёт за 3 секунды.
// Цель — найти "точку слома" Django REST.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';
import { makeSummary } from './lib/summary.js';

const GO_URL = __ENV.GO_URL || 'http://host.docker.internal:8080';
const DJANGO_URL = __ENV.DJANGO_URL || 'http://host.docker.internal:8000';

const sendLatency = new Trend('latency_message_send', true);

export const options = {
  scenarios: {
    capacity: {
      executor: 'ramping-vus',
      startVUs: 1,
      stages: [
        { duration: '30s', target: 20 },
        { duration: '30s', target: 50 },
        { duration: '30s', target: 100 },
        { duration: '30s', target: 150 },
        { duration: '30s', target: 200 },
        { duration: '30s', target: 250 },
        { duration: '30s', target: 300 },
        { duration: '20s', target: 0 },
      ],
      gracefulRampDown: '10s',
      tags: { phase: 'capacity' },
    },
  },
  thresholds: {
    'http_req_failed':   ['rate<0.05'],
    'http_req_duration': ['p(95)<3000'],
  },
};

function login(userId) {
  const res = http.post(`${GO_URL}/api/auth/dev-token`,
    JSON.stringify({ userId }), { headers: { 'Content-Type': 'application/json' } });
  return res.status === 200 ? res.json('token') : null;
}

export function setup() {
  const token = login(1);
  if (!token) return { token: null };
  const res = http.post(`${DJANGO_URL}/api/chats/`,
    { userIds: '2', title: 'capacity-chat' },
    { headers: { Authorization: `Bearer ${token}` } });
  const chatId = res.status < 300 ? res.json('id') : null;
  return { token, chatId };
}

export default function (data) {
  if (!data.token || !data.chatId) { sleep(1); return; }
  const h = { Authorization: `Bearer ${data.token}` };

  const send = http.post(`${DJANGO_URL}/api/messages/`,
    { text: `cap VU ${__VU}`, chat_id: String(data.chatId) },
    { headers: h, tags: { name: 'messages/send' } });
  check(send, { 'send 2xx': r => r.status >= 200 && r.status < 300 });
  sendLatency.add(send.timings.duration);

  sleep(1);
}

export const handleSummary = makeSummary('django_capacity');
