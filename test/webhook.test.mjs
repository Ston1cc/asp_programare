import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_ID, calls, aspCalls, sentTo, fake, invalidMessages } from './helpers/webhook-env.mjs';
import { store, ttls, clients } from './helpers/fake-redis.mjs';

const { default: handler } = await import('../api/telegram-webhook.js');
const userStore = await import('../src/userStore.js');
const { CONSENT_VERSION } = await import('../src/consent.js');

const STRANGER = 2000;
const IDNP = '2000000000004'; // fictiv, dar cu cifra de control corecta

beforeEach(() => {
  store.clear();
  ttls.clear();
  calls.length = 0;
  invalidMessages.length = 0;
  fake.respond = null;
  delete process.env.PAYMENT_INSTRUCTIONS;
});

// Orice mesaj trimis in orice test de aici trebuie sa fie MarkdownV2 valid.
afterEach(() => assert.deepEqual(invalidMessages, []));

async function post(body, secret = 'test-secret') {
  const res = {
    code: null,
    status(code) { this.code = code; return this; },
    json() { return this; },
  };
  await handler({ method: 'POST', headers: { 'x-telegram-bot-api-secret-token': secret }, body }, res);
  return res.code;
}

const say = (chatId, text, extra = {}) =>
  post({ message: { message_id: 1, chat: { id: chatId, type: 'private' }, from: { id: chatId, first_name: 'Test' }, text, ...extra } });

const press = (fromId, data) =>
  post({ callback_query: { id: 'cq', data, from: { id: fromId }, message: { message_id: 5, chat: { id: fromId } } } });

const approve = (chatId) => userStore.setAccessStatus(chatId, 'approved');
const consent = (chatId) => userStore.setConsent(chatId, CONSENT_VERSION);
const person = { idnp: IDNP, seriaAndNumber: 'A11111111', issueDate: '2020-01-01T00:00:00' };

test('secret gresit: 401, nimic facut', async () => {
  assert.equal(await post({ message: { chat: { id: STRANGER }, text: '/acum' } }, 'gresit'), 401);
  assert.equal(calls.length, 0);
  assert.equal(store.size, 0);
});

test('strain: doar cerere de acces, fara cereri ASP; proprietarul e anuntat o singura data', async () => {
  await say(STRANGER, '/acum');
  await say(STRANGER, '/acum');
  assert.equal(aspCalls().length, 0);
  assert.equal(sentTo(OWNER_ID).length, 1);
  assert.equal((await userStore.getAccess(STRANGER)).status, 'pending');
  assert.equal(await userStore.getPerson(STRANGER), null);
});

test('strain: comenzile de proprietar nu fac nimic', async () => {
  await approve(3000);
  for (const cmd of ['/utilizatori', '/cereri', '/status', '/revoca 3000', `/pastreaza ${STRANGER}`]) await say(STRANGER, cmd);
  assert.equal((await userStore.getAccess(3000)).status, 'approved');
});

test('buton Aproba apasat de altcineva: refuzat', async () => {
  await say(STRANGER, '/start');
  await press(STRANGER, `approve:${STRANGER}`);
  assert.equal((await userStore.getAccess(STRANGER)).status, 'pending');
});

test('buton Aproba apasat de proprietar: aprobat', async () => {
  await say(STRANGER, '/start');
  await press(OWNER_ID, `approve:${STRANGER}`);
  assert.equal((await userStore.getAccess(STRANGER)).status, 'approved');
});

test('aprobat fara acord: nimic salvat, nicio cerere ASP', async () => {
  await approve(STRANGER);
  await say(STRANGER, '/inregistrare');
  assert.equal(await userStore.getPendingRegistration(STRANGER), null);
  await say(STRANGER, '/acum');
  assert.equal(aspCalls().length, 0);
});

test('neaprobat: butonul de acord nu salveaza nimic', async () => {
  await press(STRANGER, 'consent:yes');
  assert.equal(await userStore.getConsent(STRANGER), null);
});

test('inregistrare: mesajul cu date e sters, iar IDNP-ul nu sta in clar in Redis', async () => {
  await approve(STRANGER);
  await press(STRANGER, 'consent:yes');
  await say(STRANGER, IDNP);
  assert.ok(calls.some((c) => c.method === 'deleteMessage'));
  assert.equal((await userStore.getPendingRegistration(STRANGER)).step, 'seria');
  assert.ok(![...store.values()].some((v) => v.includes(IDNP)));
});

test('grup: botul iese si nu salveaza nimic', async () => {
  await say(-500, '/acum', { chat: { id: -500, type: 'group' } });
  assert.ok(calls.some((c) => c.method === 'leaveChat'));
  assert.equal(store.size, 0);
});

test('/sterge: datele raman pana la confirmare', async () => {
  await approve(STRANGER);
  await userStore.setPerson(STRANGER, person);
  await consent(STRANGER);
  await say(STRANGER, '/sterge');
  assert.ok(await userStore.getPerson(STRANGER));
  await press(STRANGER, 'del:no');
  assert.ok(await userStore.getPerson(STRANGER));
  await press(STRANGER, 'del:yes');
  assert.equal(await userStore.getPerson(STRANGER), null);
  assert.equal(await userStore.getConsent(STRANGER), null);
});

test('proprietar: /revoca sterge acces, date si acord', async () => {
  await approve(STRANGER);
  await userStore.setPerson(STRANGER, person);
  await consent(STRANGER);
  await say(OWNER_ID, `/revoca ${STRANGER}`);
  assert.equal(await userStore.getAccess(STRANGER), null);
  assert.equal(await userStore.getPerson(STRANGER), null);
  assert.equal(await userStore.getConsent(STRANGER), null);
});

test('proprietar: /pastreaza cu id gresit nu revoca pe nimeni', async () => {
  await approve(3000);
  await approve(4000);
  await say(OWNER_ID, '/pastreaza 3000 9999');
  assert.equal((await userStore.getAccess(4000)).status, 'approved');
});

test('setari: un strain nu le poate schimba, un aprobat doar pe ale lui', async () => {
  await press(STRANGER, 'pref:gear:automata');
  assert.equal(await userStore.getPrefs(STRANGER), null);
  await approve(STRANGER);
  await press(STRANGER, 'pref:gear:automata');
  assert.equal((await userStore.getPrefs(STRANGER)).gearbox, 'automata');
  assert.equal(await userStore.getPrefs(OWNER_ID), null);
});

test('plata activa: strainul nu ajunge la proprietar pana nu trimite dovada', async () => {
  process.env.PAYMENT_INSTRUCTIONS = 'Plateste aici';
  await say(STRANGER, '/start');
  assert.equal(sentTo(OWNER_ID).length, 0);
  assert.equal((await userStore.getAccess(STRANGER)).status, 'unpaid');
  await say(STRANGER, undefined, { photo: [{ file_id: 'x' }] });
  assert.equal((await userStore.getAccess(STRANGER)).status, 'pending');
  assert.ok(calls.some((c) => c.method === 'copyMessage'));
  assert.equal(sentTo(OWNER_ID).length, 1);
});

const later = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const lastTo = (chatId) => sentTo(chatId).at(-1)?.body.text ?? '';

test('buton vechi (answerCallbackQuery da 400): solicitantul e anuntat oricum', async () => {
  await say(STRANGER, '/start');
  fake.respond = (href, method) =>
    method === 'answerCallbackQuery' ? new Response('{"description":"query is too old"}', { status: 400 }) : undefined;
  await press(OWNER_ID, `approve:${STRANGER}`);
  assert.match(lastTo(STRANGER), /Ai fost aprobat/);
});

test('date scrise dupa expirarea inregistrarii: mesajul e sters, userul afla de ce', async () => {
  await approve(STRANGER);
  await consent(STRANGER);
  await say(STRANGER, 'AB1234567');
  assert.equal(calls.filter((c) => c.method === 'deleteMessage').length, 1);
  assert.match(lastTo(STRANGER), /inregistrare/);
});

test('IDNP scris inainte de aprobare: sters din chat; un mesaj obisnuit nu', async () => {
  await say(STRANGER, 'salut');
  assert.equal(calls.filter((c) => c.method === 'deleteMessage').length, 0);
  await say(STRANGER, IDNP);
  assert.equal(calls.filter((c) => c.method === 'deleteMessage').length, 1);
});

test('/sterge scoate si numele, dar pastreaza accesul si TTL-ul; un acord nou il pune la loc', async () => {
  await say(STRANGER, '/start');
  await approve(STRANGER);
  const ttl = ttls.get(`access:${STRANGER}`);
  await press(STRANGER, 'del:yes');
  const access = await userStore.getAccess(STRANGER);
  assert.equal(access.status, 'approved');
  assert.equal(access.name, undefined);
  assert.equal(ttls.get(`access:${STRANGER}`), ttl);
  await post({ callback_query: { id: 'cq', data: 'consent:yes', from: { id: STRANGER, first_name: 'Ana' } } });
  assert.equal((await userStore.getAccess(STRANGER)).name, 'Ana');
});

test('/revoca: un id gresit nu e confirmat ca revocat, fara id arata folosirea', async () => {
  await approve(STRANGER);
  await say(OWNER_ID, '/revoca 9999');
  assert.match(lastTo(OWNER_ID), /nu avea acces/);
  await say(OWNER_ID, '/revoca');
  assert.match(lastTo(OWNER_ID), /Folosire/);
  assert.ok(await userStore.getAccess(STRANGER));
});

test('setari: o fereastra goala sau trecuta e refuzata, stergerea merge mereu', async () => {
  const answer = async (step, text) => {
    await userStore.setPendingRegistration(OWNER_ID, { step });
    await say(OWNER_ID, text);
  };
  await answer('prefBefore', '01.01.2025');
  assert.equal(await userStore.getPrefs(OWNER_ID), null);
  await answer('prefBefore', later(5));
  await answer('prefLastExam', later(9));
  assert.equal((await userStore.getPrefs(OWNER_ID)).lastExam, null);
  await answer('prefLastExam', later(2));
  assert.equal((await userStore.getPrefs(OWNER_ID)).lastExam, later(2));
  // Fereastra salvata inainte de aceasta regula: 0 trebuie sa scoata userul din ea.
  await userStore.setPrefs(OWNER_ID, { from: later(9), lastExam: later(9), before: later(5) });
  await answer('prefFrom', '0');
  assert.equal((await userStore.getPrefs(OWNER_ID)).from, null);
});

test('conexiune Redis moarta: urmatoarea comanda se reconecteaza', async () => {
  await userStore.getPrefs(OWNER_ID);
  clients.at(-1).isOpen = false;
  assert.equal(await userStore.getPrefs(OWNER_ID), null);
});

test('blocarea ASP nu expune IDNP-ul printr-un hash fara cheie', async () => {
  const { createHash } = await import('node:crypto');
  await userStore.setAspBlock(IDNP, new Date(Date.now() + 60_000));
  assert.ok(await userStore.getAspBlock(IDNP));
  const plain = createHash('sha256').update(IDNP).digest('hex');
  assert.ok(![...store.keys()].some((k) => k.includes(plain) || k.includes(IDNP)));
});

test('raspunsurile proprietarului si ale invitatului sunt MarkdownV2 valid', async () => {
  await say(STRANGER, '/start');
  await approve(STRANGER);
  await consent(STRANGER);
  await userStore.setPerson(STRANGER, person);
  await userStore.setStatus('owner', {
    lastRun: new Date().toISOString(), nextIntervalSeconds: 540, unread: ['Practic urgent — Calea Ieșilor 14'],
    aspDaily: { date: 'x', count: 160 }, aspDailyBackup: { date: 'x', count: 12 },
    backupRateLimitedUntil: new Date(Date.now() + 3_600_000).toISOString(),
  });
  for (const cmd of ['/help', '/status', '/statistici', '/setari', '/utilizatori', '/cereri', '/pastreaza', '/acum']) await say(OWNER_ID, cmd);
  assert.ok(sentTo(OWNER_ID).some((c) => /Necitite.*Ieșilor/.test(c.body.text) && /12 pe rezervă/.test(c.body.text)));
  for (const cmd of ['/help', '/confidentialitate', '/setari', '/notificari', '/sterge', '/acum', '/inregistrare']) await say(STRANGER, cmd);
});
