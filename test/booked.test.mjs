import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_ID, calls, aspCalls, sentTo } from './helpers/webhook-env.mjs';
import { store } from './helpers/fake-redis.mjs';

const { default: handler } = await import('../api/telegram-webhook.js');
const userStore = await import('../src/userStore.js');
const { runGuests } = await import('../src/guests.js');
const { checkPerson } = await import('../src/check.js');
const { DEFAULT_PREFS, buildCheckLine } = await import('../src/prefs.js');
const { EMPTY_STATE } = await import('../src/state.js');
const { CONSENT_VERSION } = await import('../src/consent.js');
const { BOOKING_KEYBOARD } = await import('../src/telegram.js');

const GUEST = 2000;

beforeEach(() => {
  store.clear();
  calls.length = 0;
});

async function post(body) {
  const res = { status() { return this; }, json() { return this; } };
  await handler({ method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'test-secret' }, body }, res);
}
const press = (fromId, data) =>
  post({ callback_query: { id: 'cq', data, from: { id: fromId }, message: { message_id: 5, chat: { id: fromId } } } });

async function guest() {
  await userStore.setAccessStatus(GUEST, 'approved');
  await userStore.setPerson(GUEST, { idnp: '2000000000000', seriaAndNumber: 'A11111111', issueDate: '2020-01-01T00:00:00' });
  await userStore.setConsent(GUEST, CONSENT_VERSION);
}

test('alerta are butonul „Am programat"', () => {
  assert.ok(BOOKING_KEYBOARD.inline_keyboard.flat().some((b) => b.callback_data === 'booked'));
});

test('strain: butonul nu schimba nimic', async () => {
  await press(GUEST, 'booked');
  assert.equal(await userStore.getPrefs(GUEST), null);
});

test('proprietar: pauza si reluare; alerta nu e editata; dublu-tap la reluare ramane pornit', async () => {
  await press(OWNER_ID, 'booked');
  assert.equal((await userStore.getPrefs(OWNER_ID)).paused, true);
  assert.ok(!calls.some((c) => c.method === 'editMessageText'));
  await press(OWNER_ID, 'pref:resume');
  await press(OWNER_ID, 'pref:resume');
  assert.equal((await userStore.getPrefs(OWNER_ID)).paused, false);
});

test('invitat in pauza: nicio cerere ASP, niciun mesaj, state golit', async () => {
  await guest();
  await userStore.setGuestState(GUEST, { ...EMPTY_STATE(), initialized: { x: true } });
  await press(GUEST, 'booked');
  calls.length = 0;
  const summary = await runGuests({ telegram: { botToken: 'test-token', chatId: String(OWNER_ID) } });
  assert.equal(summary.skipped, 1);
  assert.equal(aspCalls().length, 0);
  assert.equal(sentTo(GUEST).length, 0);
  assert.deepEqual((await userStore.getGuestState(GUEST)).initialized, {});
});

test('checkPerson in pauza: nu cere nimic si uita categoriile', async () => {
  let asked = 0;
  const state = { ...EMPTY_STATE(), initialized: { 'teoretic-obisnuit': true } };
  const result = await checkPerson({
    person: {},
    state,
    prefs: { ...DEFAULT_PREFS, paused: true },
    fetchDates: async () => { asked += 1; return []; },
  });
  assert.equal(asked, 0);
  assert.deepEqual(result.messages, []);
});

test('/setari arata cadenta, iar in pauza butonul de reluare', async () => {
  await guest();
  await userStore.setStatus('owner', { nextIntervalSeconds: 540 });
  await post({ message: { message_id: 1, chat: { id: GUEST, type: 'private' }, from: { id: GUEST }, text: '/setari' } });
  assert.match(sentTo(GUEST).at(-1).body.text, /72 min/);
  await press(GUEST, 'booked');
  await post({ message: { message_id: 2, chat: { id: GUEST, type: 'private' }, from: { id: GUEST }, text: '/setari' } });
  const last = sentTo(GUEST).at(-1).body;
  assert.match(last.text, /oprite/);
  assert.equal(last.reply_markup.inline_keyboard[0][0].callback_data, 'pref:resume');
});

test('linia de cadenta: nicio categorie', () => {
  assert.match(buildCheckLine({ ...DEFAULT_PREFS, teoretic: false, practic: false }, 540), /nicio categorie/);
});
