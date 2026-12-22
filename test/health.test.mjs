import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trackHealth } from '../src/health.js';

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

test('un singur mesaj, abia dupa 3 ore de esecuri', () => {
  const { sent } = run([['08:00', failed], ['10:59', failed], ['11:00', failed], ['15:00', failed]]);
  assert.deepEqual(sent, ['11:00']);
});

test('o citire reusita reseteaza numaratoarea', () => {
  const { sent, state } = run([['08:00', failed], ['10:00', ok], ['11:00', failed]]);
  assert.deepEqual(sent, []);
  assert.equal(state.failingSince, at('11:00').toISOString());
});

test('dupa revenire, o noua oprire alerteaza din nou', () => {
  const { sent } = run([['00:00', failed], ['03:00', failed], ['04:00', ok], ['05:00', failed], ['08:00', failed]]);
  assert.deepEqual(sent, ['03:00', '08:00']);
});

test('limita ASP singura nu porneste alarma', () => {
  assert.deepEqual(run([['08:00', limited], ['12:00', limited]]).sent, []);
});

test('nicio categorie activa: nimic de citit, nicio alarma', () => {
  assert.deepEqual(run([['08:00', failed], ['12:00', { selected: 0, read: 0, allFailed: false }]]).sent, []);
});
