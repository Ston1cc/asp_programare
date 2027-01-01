import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_ID, calls, aspCalls, sentTo, fake, invalidMessages } from './helpers/webhook-env.mjs';
import { store } from './helpers/fake-redis.mjs';

process.env.NOTIFY_SECRET = 'notify-secret';
process.env.WATCHDOG_ALERTS = 'on';
const { default: notify } = await import('../api/notify-guests.js');
const { default: watchdog } = await import('../api/watchdog.js');
const { default: webhook } = await import('../api/telegram-webhook.js');
const { runGuests } = await import('../src/guests.js');
const userStore = await import('../src/userStore.js');
const { CONSENT_VERSION } = await import('../src/consent.js');
const { CATEGORIES } = await import('../src/config.js');
const { DEFAULT_PREFS } = await import('../src/prefs.js');
const { EMPTY_STATE } = await import('../src/state.js');

const GUEST = 2000;
const telegram = { botToken: 't', chatId: String(OWNER_ID) };
const KEY = 'teoretic-obisnuit';
const now = new Date('2026-12-16T10:00:00Z');
const minutes = (n) => new Date(now.getTime() + n * 60_000);
const dateCalls = () => calls.filter((c) => c.url.endsWith('/qmatic/dates')).length;

const respond = (telegramStatus) => (href, method) => {
  if (method) return telegramStatus === 200 ? undefined : new Response('{}', { status: telegramStatus });
  if (href.includes('/get-service/')) return new Response('a'.repeat(64));
  if (href.includes('/qmatic/locations/')) return new Response(JSON.stringify(CATEGORIES.map((c) => ({ id: 1, name: c.locationName }))));
  return new Response(JSON.stringify([{ date: '2026-12-20', timeSlots: 1 }]));
};

beforeEach(async () => {
  store.clear();
  calls.length = 0;
  invalidMessages.length = 0;
  fake.respond = null;
  await userStore.setAccessStatus(GUEST, 'approved');
  await userStore.setConsent(GUEST, CONSENT_VERSION);
  await userStore.setPerson(GUEST, { idnp: '1', seriaAndNumber: 'A', issueDate: '2020-01-01T00:00:00' });
  await userStore.setPrefs(GUEST, { ...DEFAULT_PREFS, practic: false, urgent: false });
  await userStore.setGuestState(GUEST, {
    ...EMPTY_STATE(),
    initialized: { [KEY]: true },
    earliest: { [KEY]: '2026-12-28' },
    slots: { [`${KEY}|2026-12-28`]: { date: '2026-12-28', timeSlots: 1 } },
  });
});

async function call(handler, req) {
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await handler({ headers: {}, ...req }, res);
  return res;
}

test('invitat: alerta trimisa o singura data', async () => {
  fake.respond = respond(200);
  await runGuests({ telegram, now });
  await runGuests({ telegram, now: minutes(60) });
  assert.equal(sentTo(GUEST).length, 1);
});

test('invitat care a blocat botul: verificat la intervalul lui, nu la fiecare bataie', async () => {
  fake.respond = respond(403);
  await runGuests({ telegram, now });
  await runGuests({ telegram, now: minutes(3) });
  assert.equal(dateCalls(), 1);
  // Alerta nu s-a pierdut: dupa deblocare pleaca la urmatoarea verificare.
  fake.respond = respond(200);
  calls.length = 0;
  await runGuests({ telegram, now: minutes(20) });
  assert.equal(sentTo(GUEST).length, 1);
});

test('fara timp ramas: nicio cerere ASP, invitatul ramane scadent', async () => {
  fake.respond = respond(200);
  assert.equal((await runGuests({ telegram, now, budgetMs: 0 })).skipped, 1);
  assert.equal(dateCalls(), 0);
  await runGuests({ telegram, now: minutes(1) });
  assert.equal(sentTo(GUEST).length, 1);
});

test('limita 429 a checker-ului ajunge la /acum: zero cereri ASP', async () => {
  const until = new Date(Date.now() + 3_600_000).toISOString();
  await userStore.deleteAccess(GUEST);
  const req = { method: 'POST', body: { lastRun: new Date().toISOString(), rateLimitedUntil: until } };
  const res = await call(notify, { ...req, headers: { authorization: 'Bearer notify-secret' } });
  assert.equal(res.code, 200);
  await call(webhook, {
    method: 'POST',
    headers: { 'x-telegram-bot-api-secret-token': 'test-secret' },
    body: { message: { message_id: 1, chat: { id: OWNER_ID, type: 'private' }, text: '/acum' } },
  });
  assert.equal(aspCalls().length, 0);
  assert.match(sentTo(OWNER_ID)[0].body.text, /Limita zilnică ASP/);
});

test('watchdog: alerta si revenirea chiar ajung pe Telegram', async () => {
  await userStore.setStatus('owner', { lastRun: new Date(Date.now() - 5 * 3_600_000).toISOString(), nextIntervalSeconds: 540 });
  assert.equal((await call(watchdog, { method: 'GET' })).code, 200);
  await userStore.setStatus('owner', { lastRun: new Date().toISOString(), nextIntervalSeconds: 540 });
  assert.equal((await call(watchdog, { method: 'GET' })).code, 200);
  assert.equal(sentTo(OWNER_ID).length, 2);
  assert.deepEqual(invalidMessages, []);
});

test('invitat: alerta veche se editeaza cand ziua s-a ocupat, cu optiunea de oprire', async () => {
  fake.respond = respond(200);
  await runGuests({ telegram, now });
  assert.equal((await userStore.getGuestState(GUEST)).alerts.length, 1);
  fake.respond = (href, method) => (href.endsWith('/qmatic/dates') ? new Response('[]') : respond(200)(href, method));
  await runGuests({ telegram, now: minutes(60) });
  const edits = calls.filter((c) => c.method === 'editMessageText');
  assert.equal(edits.length, 1);
  assert.match(edits[0].body.text, /notificari/);
  assert.equal(sentTo(GUEST).length, 1);
  assert.deepEqual((await userStore.getGuestState(GUEST)).alerts, []);
  assert.deepEqual(invalidMessages, []);
});
