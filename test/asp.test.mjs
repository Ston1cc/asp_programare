import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { calls, fake } from './helpers/webhook-env.mjs';

const { fetchCategoryDates } = await import('../src/asp.js');
const { buildLiveReply } = await import('../src/live.js');
const { sendTelegramMessage } = await import('../src/telegram.js');
const { CATEGORIES } = await import('../src/config.js');
const { DEFAULT_PREFS } = await import('../src/prefs.js');

const person = { idnp: '0', seriaAndNumber: 'A', issueDate: '2020-01-01T00:00:00' };
const theory = { ...DEFAULT_PREFS, practic: false, urgent: false };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
const dateCalls = () => calls.filter((c) => c.url.endsWith('/qmatic/dates'));

/** ASP care raspunde corect la primii doi pasi; `dates` decide pasul al treilea. */
const asp = (dates) => (href, method, body, options) => {
  if (href.includes('/get-service/')) return new Response('a'.repeat(64));
  if (href.includes('/qmatic/locations/')) return json([...new Set(CATEGORIES.map((c) => c.locationName))].map((name) => ({ id: name, name })));
  if (href.endsWith('/qmatic/dates')) return dates(options);
};
const hang = ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));

beforeEach(() => {
  calls.length = 0;
  fake.respond = null;
});

test('4xx la dates: o singura cerere, fara reincercari din cota', async () => {
  fake.respond = asp(() => json({}, 400));
  await assert.rejects(fetchCategoryDates(CATEGORIES[0], person, { fetchOptions: { retryDelays: [1, 1, 1] } }), /HTTP 400/);
  assert.equal(dateCalls().length, 1);
});

test('5xx la dates: se reincearca', async () => {
  let n = 0;
  fake.respond = asp(() => (++n < 3 ? json({}, 503) : json([])));
  assert.deepEqual(await fetchCategoryDates(CATEGORIES[0], person, { fetchOptions: { retryDelays: [1, 1, 1] } }), []);
});

test('/acum: ASP agatat -> raspuns in buget, nu tacere', async () => {
  fake.respond = asp(hang);
  // Timerul lui AbortSignal.timeout nu tine procesul viu; in productie il tine socketul.
  const alive = setInterval(() => {}, 1000);
  const started = Date.now();
  const { message } = await buildLiveReply(person, { prefs: theory, budgetMs: 100 });
  clearInterval(alive);
  assert.ok(Date.now() - started < 1500);
  assert.match(message, /1\/1 categorii/);
});

test('/acum: zile intr-un format necunoscut = necitit, nu exceptie si nu „fara zile"', async () => {
  fake.respond = asp(() => json([{ day: '2026-12-25' }]));
  const { message, errors } = await buildLiveReply(person, { prefs: theory });
  assert.equal(errors.length, 1);
  assert.match(message, /1\/1 categorii/);
});

test('/acum: spune ca „Până la" a trecut', async () => {
  fake.respond = asp(() => json([]));
  const { message } = await buildLiveReply(person, { prefs: { ...theory, before: '2025-01-01' } });
  assert.match(message, /a trecut/);
});

test('Telegram: 5xx se reincearca o data, 403 deloc', async () => {
  let status = 502;
  fake.respond = () => {
    const res = status === 200 ? undefined : json({ ok: false }, status);
    if (status === 502) status = 200;
    return res;
  };
  await sendTelegramMessage({ botToken: 't', chatId: 1 }, 'x');
  assert.equal(calls.length, 2);
  calls.length = 0;
  status = 403;
  await assert.rejects(sendTelegramMessage({ botToken: 't', chatId: 1 }, 'x'), (err) => err.status === 403);
  assert.equal(calls.length, 1);
});
