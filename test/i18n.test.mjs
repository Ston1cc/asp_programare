import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { OWNER_ID, calls, sentTo, fake, invalidMessages } from './helpers/webhook-env.mjs';
import { store } from './helpers/fake-redis.mjs';
import { markdownError } from './helpers/markdown.mjs';

const { default: handler } = await import('../api/telegram-webhook.js');
const { default: ownerPrefs } = await import('../api/owner-prefs.js');
const userStore = await import('../src/userStore.js');
const { runGuests } = await import('../src/guests.js');
const { CONSENT_VERSION } = await import('../src/consent.js');
const { CATEGORIES } = await import('../src/config.js');
const { DEFAULT_PREFS, buildSettingsKeyboard, buildTargetNote } = await import('../src/prefs.js');
const { EMPTY_STATE } = await import('../src/state.js');
const { advanceRegistration } = await import('../src/registration.js');
const { escapeMarkdownV2 } = await import('../src/format.js');
const { LANGS, TEXTS, countLabel, detectLang } = await import('../src/i18n.js');

const GUEST = 2000;
const person = { idnp: '2000000000004', seriaAndNumber: 'A11111111', issueDate: '2020-01-01T00:00:00' };

beforeEach(() => {
  store.clear();
  calls.length = 0;
  invalidMessages.length = 0;
  fake.respond = null;
  delete process.env.PAYMENT_INSTRUCTIONS;
});
afterEach(() => assert.deepEqual(invalidMessages, []));

const res = () => ({ status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });
const post = (body) => handler({ method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'test-secret' }, body }, res());
const say = (id, text, code) =>
  post({ message: { message_id: 1, chat: { id, type: 'private' }, from: { id, first_name: 'T', language_code: code }, text } });
const press = (id, data, code) =>
  post({ callback_query: { id: 'cq', data, from: { id, language_code: code }, message: { message_id: 5, chat: { id } } } });
const texts = (id) => sentTo(id).map((c) => c.body.text);
const pickers = (id) => texts(id).filter((x) => x === '🌐').length;

async function approved(lang) {
  await userStore.setAccessStatus(GUEST, 'approved');
  await userStore.setConsent(GUEST, CONSENT_VERSION);
  await userStore.setPerson(GUEST, person);
  if (lang) await userStore.setLang(GUEST, lang);
}

test('fiecare text exista in toate limbile, cu aceiasi parametri, si e folosit', () => {
  const code = ['src', 'src/webhook', 'scripts']
    .flatMap((dir) => readdirSync(dir).filter((n) => /\.m?js$/.test(n) && n !== 'i18n.js').map((n) => readFileSync(`${dir}/${n}`, 'utf8')))
    .join('\n') + readFileSync('src/i18n.js', 'utf8').split('/** Textul simplu')[1];
  for (const [key, entry] of Object.entries(TEXTS)) {
    assert.deepEqual(Object.keys(entry), LANGS, key);
    assert.ok(code.includes(`'${key}'`), `nefolosit: ${key}`);
    const rendered = LANGS.map((lang) => {
      assert.equal(typeof entry[lang], typeof entry.ro, key);
      assert.equal(entry[lang].length > 0 && typeof entry[lang] === 'function' ? entry[lang].length : 0, typeof entry.ro === 'function' ? entry.ro.length : 0, key);
      return typeof entry[lang] === 'function' ? entry[lang]('A', 'B') : entry[lang];
    });
    assert.match(rendered[1], /[а-яё]/i, key);
    for (const text of rendered) assert.equal(markdownError(escapeMarkdownV2(text)), null, key);
  }
});

test('numerele se acorda', () => {
  assert.deepEqual([1, 3, 20].map((n) => countLabel('ro', n, 'slot')), ['1 loc', '3 locuri', '20 de locuri']);
  assert.deepEqual([1, 2, 5, 11, 12, 21, 22].map((n) => countLabel('ru', n, 'slot')), ['1 место', '2 места', '5 мест', '11 мест', '12 мест', '21 место', '22 места']);
  assert.deepEqual([1, 2].map((n) => countLabel('en', n, 'slot')), ['1 slot', '2 slots']);
});

test('limba din Telegram; necunoscuta = romana', () => {
  assert.deepEqual(['ru', 'en-US', 'ro', 'fr', undefined].map(detectLang), ['ru', 'en', 'ro', 'ro', 'ro']);
});

test('chat nou: limba lui Telegram, butoanele de limba o singura data; proprietarul primeste romana', async () => {
  await say(GUEST, '/start', 'ru');
  await say(GUEST, '/start', 'ru');
  assert.equal(pickers(GUEST), 1);
  assert.ok(texts(GUEST).some((x) => /Заявка отправлена/.test(x)));
  assert.match(texts(OWNER_ID)[0], /Cerere nouă/);
});

test('limba aleasa bate limba din Telegram, si inainte de aprobare', async () => {
  await press(GUEST, 'lang:en', 'ru');
  await say(GUEST, '/confidentialitate', 'ru');
  assert.match(texts(GUEST).at(-1), /Your data/);
  await press(GUEST, 'lang:xx', 'ru');
  assert.equal(await userStore.getLang(GUEST), 'en');
});

test('aprobarea ajunge in limba solicitantului, nu a proprietarului', async () => {
  await say(GUEST, '/start', 'ru');
  await press(OWNER_ID, `approve:${GUEST}`, 'en');
  assert.match(texts(GUEST).at(-1), /Одобрено/);
});

test('proprietar: romana pana alege altceva, indiferent de limba Telegram', async () => {
  await say(OWNER_ID, '/setari', 'en');
  assert.match(texts(OWNER_ID).at(-1), /Setări/);
  await press(OWNER_ID, 'lang:en', 'en');
  await say(OWNER_ID, '/setari', 'en');
  assert.match(texts(OWNER_ID).at(-1), /Settings/);
});

test('CI primeste limba proprietarului', async () => {
  process.env.NOTIFY_SECRET = 'n';
  await userStore.setLang(OWNER_ID, 'ru');
  const r = res();
  await ownerPrefs({ method: 'GET', headers: { authorization: 'Bearer n' } }, r);
  assert.equal(r.body.lang, 'ru');
});

test('/limba in mijlocul inregistrarii nu o anuleaza', async () => {
  await userStore.setAccessStatus(GUEST, 'approved');
  await press(GUEST, 'consent:yes');
  await say(GUEST, '/limba');
  await press(GUEST, 'lang:en');
  await say(GUEST, '123');
  assert.match(texts(GUEST).at(-1), /Wrong IDNP[\s\S]*1\/3/);
});

test('/sterge confirma in limba chat-ului si sterge si limba', async () => {
  await approved('en');
  await press(GUEST, 'del:yes', 'ru');
  assert.match(calls.find((c) => c.method === 'editMessageText').body.text, /Deleted/);
  assert.equal(await userStore.getLang(GUEST), null);
});

test('/sterge: daca mesajul nu se poate edita, confirmarea vine separat', async () => {
  await approved('en');
  fake.respond = (href, method) => (method === 'editMessageText' ? new Response('{}', { status: 400 }) : undefined);
  await press(GUEST, 'del:yes');
  assert.match(texts(GUEST).at(-1), /Deleted/);
  assert.equal(await userStore.getPerson(GUEST), null);
});

test('seria scrisa cu litere chirilice: acceptata la inregistrare, stearsa din chat in afara ei', async () => {
  const { pending } = advanceRegistration({ step: 'seria', idnp: '1' }, 'АВ1234567', 'ru');
  assert.equal(pending.seria, 'AB1234567');
  await approved('ru');
  await say(GUEST, 'АВ1234567', 'ru');
  assert.ok(calls.some((c) => c.method === 'deleteMessage'));
});

for (const lang of LANGS) {
  test(`${lang}: toate comenzile si alerta sunt MarkdownV2 valid, fara resturi din alta limba`, async () => {
    await approved(lang);
    for (const c of ['/help', '/confidentialitate', '/setari', '/notificari', '/notificari', '/sterge', '/acum', '/inregistrare', 'x', '/acum', '/limba']) await say(GUEST, c);
    process.env.PAYMENT_INSTRUCTIONS = 'IBAN 1-2';
    await userStore.setLang(3000, lang);
    for (const c of ['/start', '/platit', '/start']) await say(3000, c);
    const key = 'teoretic-obisnuit';
    await userStore.setPrefs(GUEST, { ...DEFAULT_PREFS, practic: false, urgent: false });
    await userStore.setGuestState(GUEST, {
      ...EMPTY_STATE(), initialized: { [key]: true }, earliest: { [key]: '2026-12-28' },
      slots: { [`${key}|2026-12-28`]: { date: '2026-12-28', timeSlots: 1 } },
    });
    fake.respond = (href, method) => {
      if (method) return undefined;
      if (href.includes('/get-service/')) return new Response('a'.repeat(64));
      if (href.includes('/qmatic/locations/')) return new Response(JSON.stringify(CATEGORIES.map((c) => ({ id: 1, name: c.locationName }))));
      return new Response(JSON.stringify([{ date: '2026-12-20', timeSlots: 3 }]));
    };
    await runGuests({ telegram: { botToken: 't', chatId: String(OWNER_ID) }, now: new Date('2026-12-16T10:00:00Z') });
    const all = [...texts(GUEST), ...texts(3000)];
    const alert = all.find((x) => x.startsWith('🔥'));
    assert.match(alert, { ro: /3 locuri .*era Lun 28 dec/, ru: /3 места .*было Пн 28 дек/, en: /3 slots .*was Mon 28 Dec/ }[lang]);
    for (const text of all) {
      if (lang !== 'ru') assert.doesNotMatch(text, /[а-яё]/i);
      if (lang !== 'ro') assert.doesNotMatch(text, /[ăâîșț]/i);
    }
  });
}

test('setari: fara practic dispar cutia si filialele; nota de fereastra tine cont de pauza dupa examen', () => {
  const rows = (prefs) => buildSettingsKeyboard(prefs).inline_keyboard.length;
  assert.equal(rows(DEFAULT_PREFS) - rows({ ...DEFAULT_PREFS, practic: false }), 2);
  const note = buildTargetNote({ ...DEFAULT_PREFS, lastExam: '2026-12-25', from: '2027-01-01' }, new Date('2026-12-26T10:00:00Z'), 'en');
  assert.match(note, /theory from Fri 1 Jan, practical from Mon 4 Jan/);
});
