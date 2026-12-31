import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { calls, fake, invalidMessages } from './helpers/webhook-env.mjs';

const { syncAlerts, trackAlert } = await import('../src/alerts.js');
const { forgetCategories, EMPTY_STATE } = await import('../src/state.js');
const { CATEGORIES } = await import('../src/config.js');

const [a, b] = CATEGORIES;
const now = new Date('2026-12-16T10:00:00Z');
const telegram = { botToken: 't', chatId: 1 };
const event = (category, newDate) => ({ category, newDate, newTimeSlots: 2, prevDate: '2026-12-30' });
const read = (category, ...dates) => ({ category, dates: dates.map((date) => ({ date, timeSlots: 1 })) });
const edits = () => calls.filter((c) => c.method === 'editMessageText');
const sync = (alerts, categoryResults, at = now) => syncAlerts({ alerts, categoryResults, telegram, now: at });

beforeEach(() => {
  calls.length = 0;
  invalidMessages.length = 0;
  fake.respond = null;
});

test('ziua inca libera: nicio editare, alerta ramane urmarita', async () => {
  const alerts = trackAlert([], 5, [event(a, '2026-12-20')], now);
  assert.deepEqual(await sync(alerts, [read(a, '2026-12-20')]), alerts);
  assert.equal(edits().length, 0);
});

test('ziua disparuta: mesaj editat o data, cu butoanele pastrate', async () => {
  const alerts = trackAlert([], 5, [event(a, '2026-12-20')], now);
  assert.deepEqual(await sync(alerts, [read(a, '2026-12-28')]), []);
  assert.equal(edits().length, 1);
  assert.equal(edits()[0].body.message_id, 5);
  assert.match(edits()[0].body.text, /Ziua s\\-a ocupat/);
  assert.ok(edits()[0].body.reply_markup.inline_keyboard.flat().some((x) => x.callback_data === 'booked'));
  assert.deepEqual(invalidMessages, []);
});

test('doua zile in alerta: se marcheaza doar cea disparuta, apoi si cealalta', async () => {
  const alerts = trackAlert([], 5, [event(a, '2026-12-20'), event(b, '2026-12-21')], now);
  const partial = await sync(alerts, [read(a), read(b, '2026-12-21')]);
  assert.match(edits()[0].body.text, /mai devreme/);
  assert.match(edits()[0].body.text, /❌/);
  assert.equal(partial.length, 1);
  assert.deepEqual(await sync(partial, [read(a), read(b)]), []);
  assert.equal(edits().length, 2);
  assert.deepEqual(invalidMessages, []);
});

test('categoria necitita: nu se schimba nimic', async () => {
  const alerts = trackAlert([], 5, [event(a, '2026-12-20')], now);
  assert.deepEqual(await sync(alerts, [read(b)]), alerts);
  assert.equal(edits().length, 0);
});

test('ziua a trecut: alerta e uitata fara editare', async () => {
  const alerts = trackAlert([], 5, [event(a, '2026-12-20')], now);
  assert.deepEqual(await sync(alerts, [read(a)], new Date('2026-12-20T08:00:00Z')), []);
  assert.equal(edits().length, 0);
});

test('Telegram picat: se reincearca; mesaj sters (400): se uita', async () => {
  const alerts = trackAlert([], 5, [event(a, '2026-12-20')], now);
  fake.respond = () => new Response('{}', { status: 500 });
  assert.deepEqual(await sync(alerts, [read(a)]), alerts);
  fake.respond = () => new Response('{}', { status: 400 });
  assert.deepEqual(await sync(alerts, [read(a)]), []);
});

test('categorie dezactivata: nu mai e urmarita', () => {
  const alerts = trackAlert([], 5, [event(a, '2026-12-20'), event(b, '2026-12-21')], now);
  const next = forgetCategories({ ...EMPTY_STATE(), alerts }, [a.key]);
  assert.deepEqual(next.alerts[0].items.map((i) => i.key), [b.key]);
  assert.deepEqual(forgetCategories(next, [b.key]).alerts, []);
});
