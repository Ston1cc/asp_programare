import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trackHealth } from '../src/health.js';
import { markdownError } from './helpers/markdown.mjs';

const at = (hhmm) => new Date(`2026-12-22T${hhmm}:00Z`);
const failed = { selected: 2, read: 0, allFailed: true };
const limited = { selected: 2, read: 0, allFailed: false };
const ok = { selected: 2, read: 2, allFailed: false };

function run(steps) {
  let state = {};
  const sent = [];
  for (const [time, result] of steps) {
    const { message, ...next } = trackHealth(state, result, at(time));
    state = next;
    if (message) sent.push(time);
  }
  return { sent, state };
}

test('un singur mesaj, abia dupa 45 de minute de esecuri', () => {
  const { sent } = run([['08:00', failed], ['08:44', failed], ['08:45', failed], ['15:00', failed]]);
  assert.deepEqual(sent, ['08:45']);
});

test('o citire reusita reseteaza numaratoarea', () => {
  const { sent, state } = run([['08:00', failed], ['08:30', ok], ['11:00', failed]]);
  assert.deepEqual(sent, []);
  assert.equal(state.failingSince, at('11:00').toISOString());
});

test('revenirea se anunta o data, iar o noua oprire alerteaza din nou', () => {
  const { sent } = run([['00:00', failed], ['03:00', failed], ['04:00', ok], ['04:10', ok], ['05:00', failed], ['08:00', failed]]);
  assert.deepEqual(sent, ['03:00', '04:00', '08:00']);
});

test('limita ASP singura nu porneste alarma', () => {
  assert.deepEqual(run([['08:00', limited], ['12:00', limited]]).sent, []);
});

test('nicio categorie activa: nimic de citit, nicio alarma', () => {
  assert.deepEqual(run([['08:00', failed], ['12:00', { selected: 0, read: 0, allFailed: false }]]).sent, []);
});

test('mesajul de revenire spune cat a durat si e MarkdownV2 valid', () => {
  const state = { failingSince: at('08:00').toISOString(), brokenAlertSent: true };
  const { message } = trackHealth(state, ok, at('12:05'));
  assert.match(message, /4 h 5 min/);
  assert.equal(markdownError(message), null);
});

test('limita ASP dupa o oprire anuntata nu inseamna revenire', () => {
  const state = { failingSince: at('08:00').toISOString(), brokenAlertSent: true };
  assert.deepEqual(trackHealth(state, limited, at('12:00')), { ...state, message: null });
});
