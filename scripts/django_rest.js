import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Counter } from 'k6/metrics';
import { makeSummary } from './lib/summary.js';

const GO_URL = __ENV.GO_URL || 'http://host.docker.internal:8080';
const DJANGO_URL = __ENV.DJANGO_URL || 'http://host.docker.internal:8000';

const sendLatency = new Trend('latency_message_send', true);
const histLatency = new Trend('latency_message_history', true);
const sendErrors = new Counter('send_errors');

export const options = {
  scenarios: {
    smoke:   { executor: 'constant-vus', vus: 3, duration: '20s',
               tags: { phase: 'smoke' }, exec: 'happy' },
    average: { executor: 'ramping-vus', startTime: '25s',
               stages: [{ duration: '30s', target: 30 }, { duration: '1m', target: 30 }, { duration: '15s', target: 0 }],
               tags: { phase: 'average' }, exec: 'happy' },
    spike:   { executor: 'ramping-arrival-rate', startTime: '2m45s', startRate: 10, timeUnit: '1s', preAllocatedVUs: 80, maxVUs: 200,
               stages: [{ duration: '5s', target: 150 }, { duration: '20s', target: 150 }, { duration: '5s', target: 10 }],
               tags: { phase: 'spike' }, exec: 'happy' },
    stress:  { executor: 'ramping-vus', startTime: '3m25s',
               stages: [{ duration: '30s', target: 80 }, { duration: '40s', target: 160 }, { duration: '15s', target: 0 }],
               tags: { phase: 'stress' }, exec: 'happy' },
    abuse:   { executor: 'constant-arrival-rate', startTime: '25s', rate: 10, timeUnit: '1s', duration: '3m', preAllocatedVUs: 15, maxVUs: 30,
               tags: { phase: 'abuse' }, exec: 'abuse' },
  },
  thresholds: {
    'http_req_failed{phase:smoke}':   ['rate<0.02'],
    'http_req_failed{phase:average}': ['rate<0.05'],
    'http_req_duration{phase:average,name:messages/send}': ['p(95)<1500'],
    'http_req_duration{phase:average,name:messages/history}': ['p(95)<1000'],
  },
};

function login(userId) {
  const res = http.post(
    `${GO_URL}/api/auth/dev-token`,
    JSON.stringify({ userId }),
    { headers: { 'Content-Type': 'application/json' }, tags: { name: 'auth/dev-token' } },
  );
  return res.status === 200 ? res.json('token') : null;
}

export function setup() {
  const token = login(1);
  if (!token) return { token: null };
  const res = http.post(
    `${DJANGO_URL}/api/chats/`,
    { userIds: '2', title: 'loadtest-chat' },
    { headers: { Authorization: `Bearer ${token}` }, tags: { name: 'chats/create' } },
  );
  const chatId = res.status < 300 ? res.json('id') : null;
  console.log(`setup: chatId=${chatId} status=${res.status}`);
  return { token, chatId };
}

export function happy(data) {
  if (!data.token || !data.chatId) { sleep(1); return; }
  const h = { Authorization: `Bearer ${data.token}` };

  const send = http.post(
    `${DJANGO_URL}/api/messages/`,
    { text: `hello VU ${__VU} iter ${__ITER}`, chat_id: String(data.chatId) },
    { headers: h, tags: { name: 'messages/send' } },
  );
  const sok = check(send, { 'send 2xx': r => r.status >= 200 && r.status < 300 });
  if (!sok) sendErrors.add(1);
  sendLatency.add(send.timings.duration);

  const hist = http.get(
    `${DJANGO_URL}/api/messages/history/?chatId=${data.chatId}&limit=20`,
    { tags: { name: 'messages/history' } },
  );
  check(hist, { 'history 2xx': r => r.status >= 200 && r.status < 300 });
  histLatency.add(hist.timings.duration);

  sleep(Math.random() * 1.5);
}

// Corner cases: missing auth, malformed payload, oversized text, unknown chat
export function abuse(data) {
  const h = data && data.token ? { Authorization: `Bearer ${data.token}` } : {};

  const noauth = http.post(`${DJANGO_URL}/api/messages/`, { text: 'x', chat_id: '1' },
    { tags: { name: 'abuse/no-auth' } });
  check(noauth, { 'no-auth 4xx': r => r.status >= 400 && r.status < 500 });

  const bad = http.post(`${DJANGO_URL}/api/messages/`, { chat_id: 'not-a-number' },
    { headers: h, tags: { name: 'abuse/bad-payload' } });
  check(bad, { 'bad-payload 4xx': r => r.status >= 400 && r.status < 500 });

  const huge = http.post(`${DJANGO_URL}/api/messages/`,
    { text: 'x'.repeat(50000), chat_id: String((data && data.chatId) || 1) },
    { headers: h, tags: { name: 'abuse/big-text' } });
  check(huge, { 'big-text not 5xx': r => r.status < 500 });

  const ghost = http.get(`${DJANGO_URL}/api/messages/history/?chatId=99999999&limit=20`,
    { tags: { name: 'abuse/missing-chat' } });
  check(ghost, { 'missing-chat not 5xx': r => r.status < 500 });
}

export const handleSummary = makeSummary('django_rest');
