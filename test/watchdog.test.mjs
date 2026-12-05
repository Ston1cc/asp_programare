import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateWatchdog, staleAfterSeconds, buildWatchdogMessage } from '../src/watchdog.js';

const now = new Date('2026-12-05T12:00:00Z');
const ago = (s) => new Date(now.getTime() - s * 1000).toISOString();

test('staleAfter: 2x interval, minim 30 min, plus 10 min marja', () => {
  assert.equal(staleAfterSeconds(540), 1800 + 600);
  assert.equal(staleAfterSeconds(7200), 14400 + 600);
  assert.equal(staleAfterSeconds(null), 1800 + 600);
});

test('fara date: nu alerta', () => {
  assert.equal(evaluateWatchdog(null, now, null).action, 'none');
  assert.equal(evaluateWatchdog({ lastRun: 'nu-e-data' }, now, null).action, 'none');
});

test('proaspat: nimic', () => {
  assert.equal(evaluateWatchdog({ lastRun: ago(300), nextIntervalSeconds: 540 }, now, null).action, 'none');
});

test('vechi si nealertat: alert', () => {
  const v = evaluateWatchdog({ lastRun: ago(3 * 3600), nextIntervalSeconds: 540 }, now, null);
  assert.equal(v.action, 'alert');
  assert.equal(v.ageSeconds, 3 * 3600);
});

test('vechi dar deja alertat recent: nimic; dupa 6h: remind', () => {
  const status = { lastRun: ago(10 * 3600), nextIntervalSeconds: 540 };
  const recent = { lastRun: status.lastRun, at: now.getTime() - 3600 * 1000 };
  const old = { lastRun: status.lastRun, at: now.getTime() - 7 * 3600 * 1000 };
  assert.equal(evaluateWatchdog(status, now, recent).action, 'none');
  assert.equal(evaluateWatchdog(status, now, old).action, 'remind');
});

test('revenit dupa alerta: recover', () => {
  const alerted = { lastRun: ago(5 * 3600), at: now.getTime() - 3600 * 1000 };
  assert.equal(evaluateWatchdog({ lastRun: ago(120), nextIntervalSeconds: 540 }, now, alerted).action, 'recover');
});

test('mesaje: contin varsta formatata', () => {
  assert.match(buildWatchdogMessage('alert', { ageSeconds: 4320, staleAfter: 2400 }), /1h 12min/);
  assert.match(buildWatchdogMessage('recover', { ageSeconds: 120, staleAfter: 2400 }), /2 min/);
});
