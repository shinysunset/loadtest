import http from 'k6/http';
import ws from 'k6/ws';
import { check } from 'k6';
import { Trend, Counter } from 'k6/metrics';
import { makeSummary } from './lib/summary.js';

const GO_URL = __ENV.GO_URL || 'http://host.docker.internal:8080';
const DJANGO_URL = __ENV.DJANGO_URL || 'http://host.docker.internal:8000';
const DJANGO_WS_URL = __ENV.DJANGO_WS_URL || 'ws://host.docker.internal:8000';

const wsConnectFailures = new Counter('ws_connect_failures');
const wsHandshake = new Trend('ws_handshake_ms', true);

export const options = {
  scenarios: {
    smoke:   { executor: 'constant-vus', vus: 5, duration: '15s',
               tags: { phase: 'smoke' }, exec: 'chatter' },
    average: { executor: 'ramping-vus', startTime: '20s',
               stages: [{ duration: '20s', target: 50 }, { duration: '40s', target: 50 }, { duration: '10s', target: 0 }],
               tags: { phase: 'average' }, exec: 'chatter' },
    spike:   { executor: 'ramping-vus', startTime: '1m45s',
               stages: [{ duration: '5s', target: 250 }, { duration: '20s', target: 250 }, { duration: '5s', target: 0 }],
               tags: { phase: 'spike' }, exec: 'chatter' },
    stress:  { executor: 'ramping-vus', startTime: '2m20s',
               stages: [{ duration: '30s', target: 400 }, { duration: '30s', target: 0 }],
               tags: { phase: 'stress' }, exec: 'chatter' },
  },
  thresholds: {
    'ws_connect_failures': ['count<50'],
    'ws_handshake_ms{phase:average}': ['p(95)<2000'],
    checks: ['rate>0.90'],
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
    { userIds: '2', title: 'ws-loadtest' },
    { headers: { Authorization: `Bearer ${token}` } });
  const chatId = res.status < 300 ? res.json('id') : null;
  console.log(`setup: chatId=${chatId} status=${res.status}`);
  return { token, chatId };
}

export function chatter(data) {
  if (!data.token || !data.chatId) return;
  const uid = 1000 + (__VU % 500);
  const token = login(uid);
  if (!token) return;

  const url = `${DJANGO_WS_URL}/ws/chat/${data.chatId}/?token=${token}`;
  const t0 = Date.now();

  const res = ws.connect(url, { headers: { Authorization: `Bearer ${token}` } }, (socket) => {
    socket.on('open', () => {
      wsHandshake.add(Date.now() - t0);
      socket.send(JSON.stringify({ type: 'message', text: `ws hello VU ${__VU}` }));
    });
    socket.on('message', (msg) => {
      check(msg, { 'ws msg non-empty': m => m && m.length > 0 });
    });
    socket.on('error', () => wsConnectFailures.add(1));

    socket.setInterval(() => socket.send(JSON.stringify({ type: 'typing' })), 4000);
    socket.setInterval(() => socket.send(JSON.stringify({ type: 'message', text: 'ping' })), 7000);
    socket.setTimeout(() => socket.close(), 12000);
  });

  if (!res || res.status !== 101) wsConnectFailures.add(1);
  check(res, { 'ws 101': r => r && r.status === 101 });
}

export const handleSummary = makeSummary('django_ws');
