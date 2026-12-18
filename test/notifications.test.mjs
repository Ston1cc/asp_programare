import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPerson } from '../src/check.js';
import { EMPTY_STATE } from '../src/state.js';
import { DEFAULT_PREFS } from '../src/prefs.js';
import { CATEGORIES } from '../src/config.js';

const category = CATEGORIES.find((c) => c.examType === 'practic');
// Dupa 07:30, ora la care pleca vechiul rezumat zilnic.
const now = new Date('2026-12-16T10:00:00Z');
const window = { ...DEFAULT_PREFS, lastExam: '2026-12-25', before: '2026-12-28' };

function check({ known, fresh, prefs = window, initialized = true }) {
  const state = initialized
    ? {
        ...EMPTY_STATE(),
        initialized: { [category.key]: true },
        earliest: { [category.key]: known[0] },
        horizon: { [category.key]: '2027-01-31' },
        slots: Object.fromEntries(known.map((date) => [`${category.key}|${date}`, { date, timeSlots: 1 }])),
      }
    : EMPTY_STATE();
  return checkPerson({
    person: {},
    state,
    now,
    prefs,
    categories: [category],
    fetchDates: async () => fresh.map((date) => ({ date, timeSlots: 1 })),
  });
}

test('fara rezumat zilnic si fara mesaj de prima citire', async () => {
  assert.deepEqual((await check({ known: ['2026-12-20'], fresh: ['2026-12-20'], prefs: DEFAULT_PREFS })).messages, []);
  assert.deepEqual((await check({ fresh: ['2026-12-20'], prefs: DEFAULT_PREFS, initialized: false })).messages, []);
});

for (const date of ['2026-12-25', '2026-12-26', '2026-12-28']) {
  test(`fereastra 25-28: alerta pentru ${date}`, async () => {
    const { messages } = await check({ known: ['2027-01-10'], fresh: [date, '2027-01-10'] });
    assert.equal(messages.length, 1);
  });
}

for (const date of ['2026-12-24', '2026-12-29']) {
  test(`fereastra 25-28: fara alerta pentru ${date}`, async () => {
    const { messages } = await check({ known: ['2027-01-10'], fresh: [date, '2027-01-10'] });
    assert.deepEqual(messages, []);
  });
}

test('fereastra 25-28: fara alerta pentru o zi mai tarzie decat cea stiuta', async () => {
  const { messages } = await check({ known: ['2026-12-26'], fresh: ['2026-12-26', '2026-12-28'] });
  assert.deepEqual(messages, []);
});

test('doar ultimul examen: pauza de 10 zile la practic ramane', async () => {
  const prefs = { ...window, before: null };
  assert.deepEqual((await check({ known: ['2027-01-10'], fresh: ['2026-12-28', '2027-01-10'], prefs })).messages, []);
  assert.equal((await check({ known: ['2027-01-10'], fresh: ['2027-01-04', '2027-01-10'], prefs })).messages.length, 1);
});

test('„De la" + „Până la": alerta doar in interval', async () => {
  const prefs = { ...DEFAULT_PREFS, from: '2026-12-25', before: '2026-12-28' };
  for (const [date, expected] of [['2026-12-24', 0], ['2026-12-25', 1], ['2026-12-28', 1], ['2026-12-29', 0]]) {
    const { messages } = await check({ known: ['2027-01-10'], fresh: [date, '2027-01-10'], prefs });
    assert.equal(messages.length, expected, date);
  }
});

test('doar „De la": zilele dinainte sunt ignorate', async () => {
  const prefs = { ...DEFAULT_PREFS, from: '2027-01-04' };
  assert.deepEqual((await check({ known: ['2027-01-10'], fresh: ['2026-12-28', '2027-01-10'], prefs })).messages, []);
  assert.equal((await check({ known: ['2027-01-10'], fresh: ['2027-01-05', '2027-01-10'], prefs })).messages.length, 1);
});

test('„De la" mai tarziu decat pauza dupa examen: castiga „De la"', async () => {
  const prefs = { ...DEFAULT_PREFS, lastExam: '2026-12-25', from: '2027-01-08' };
  const { messages } = await check({ known: ['2027-01-10'], fresh: ['2027-01-05', '2027-01-10'], prefs });
  assert.deepEqual(messages, []);
});
