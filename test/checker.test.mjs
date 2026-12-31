import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EMPTY_STATE } from '../src/state.js';
import { getLocalDateString } from '../src/format.js';

const KEY = 'teoretic-obisnuit';
const root = fileURLToPath(new URL('..', import.meta.url));

/** Ruleaza src/index.js real, cu fetch fals si state intr-un director temporar. */
function runChecker(path, env = {}) {
  return spawnSync(process.execPath, ['--import', './test/helpers/checker-preload.mjs', 'src/index.js'], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ASP_STATE_PATH: path, TELEGRAM_STATUS: '200', OPEN_DAY: getLocalDateString(),
      ASP_IDNP: '0', ASP_DOC_SERIES: 'A', ASP_DOC_ISSUE_DATE: '2020-01-01T00:00:00',
      TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1', ...env,
    },
  });
}

test('setarile proprietarului: un prim raspuns picat nu trece pe toate cele 8 categorii', () => {
  const dir = mkdtempSync(join(tmpdir(), 'asp-checker-'));
  try {
    const path = join(dir, 'slots.json');
    assert.equal(runChecker(path, { NOTIFY_SECRET: 's' }).status, 0);
    const state = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(state.aspDaily.count, 1);
    assert.equal(state.nextIntervalSeconds, 540);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Telegram picat la alerta: alerta se reincearca, contorul ASP nu se pierde', () => {
  const dir = mkdtempSync(join(tmpdir(), 'asp-checker-'));
  try {
    const path = join(dir, 'slots.json');
    const today = getLocalDateString();
    const known = '9999-01-01';
    writeFileSync(path, JSON.stringify({
      ...EMPTY_STATE(),
      initialized: { [KEY]: true },
      earliest: { [KEY]: known },
      horizon: { [KEY]: known },
      slots: { [`${KEY}|${known}`]: { date: known, timeSlots: 1 } },
    }));
    const run = (status) => runChecker(path, { TELEGRAM_STATUS: String(status), OPEN_DAY: today });
    const state = () => JSON.parse(readFileSync(path, 'utf8'));

    assert.equal(run(403).status, 1);
    assert.equal(state().aspDaily.count, 8);
    assert.ok(state().lastRun);
    assert.equal(state().earliest[KEY], known);

    const second = run(200);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stdout.match(/TELEGRAM/g).length, 1);
    assert.equal(state().earliest[KEY], today);
    assert.doesNotMatch(run(200).stdout, /TELEGRAM/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function withState(initial, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'asp-checker-'));
  try {
    const path = join(dir, 'slots.json');
    writeFileSync(path, JSON.stringify({ ...EMPTY_STATE(), ...initial }));
    fn(path, () => JSON.parse(readFileSync(path, 'utf8')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('ASP inaccesibil: cererile esuate nu consuma bugetul, iar logul spune motivul', () => {
  const aspDaily = { date: new Date().toISOString().slice(0, 10), count: 5 };
  withState({ aspDaily }, (path, state) => {
    // O singura categorie (NOTIFY_SECRET -> teoretic obisnuit), ca reincercarile sa nu dureze 8x.
    const run = runChecker(path, { NOTIFY_SECRET: 's', ASP_DOWN: '1' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /fetch failed \(UND_ERR_CONNECT_TIMEOUT\)/);
    assert.ok(state().aspDaily.count === 5 || state().aspDaily.date !== aspDaily.date);
    assert.equal(state().consecutiveFailures, 1);
  });
});

test('revenirea netrimisa se reincearca la rularea urmatoare', () => {
  const failingSince = new Date(Date.now() - 3_600_000).toISOString();
  withState({ failingSince, brokenAlertSent: true }, (path, state) => {
    assert.equal(runChecker(path, { NOTIFY_SECRET: 's', TELEGRAM_STATUS: '403' }).status, 1);
    assert.equal(state().brokenAlertSent, true);
    assert.equal(state().failingSince, failingSince);
    assert.match(runChecker(path, { NOTIFY_SECRET: 's' }).stdout, /Văd din nou/);
    assert.equal(state().brokenAlertSent, false);
    assert.doesNotMatch(runChecker(path, { NOTIFY_SECRET: 's' }).stdout, /TELEGRAM/);
  });
});

test('proprietar: alerta e tinuta minte, apoi editata cand ziua dispare', () => {
  // Prima zi din luna viitoare: mereu in fereastra citita si mereu dupa azi.
  const [y, m] = getLocalDateString().split('-').map(Number);
  const day = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  const known = '9999-01-01';
  withState({ initialized: { [KEY]: true }, earliest: { [KEY]: known }, horizon: { [KEY]: known }, slots: { [`${KEY}|${known}`]: { date: known, timeSlots: 1 } } }, (path, state) => {
    assert.match(runChecker(path, { NOTIFY_SECRET: 's', OPEN_DAY: day }).stdout, /TELEGRAM sendMessage/);
    assert.equal(state().alerts[0].messageId, 7);
    const second = runChecker(path, { NOTIFY_SECRET: 's', OPEN_DAY: '' }).stdout;
    assert.match(second, /TELEGRAM editMessageText/);
    assert.doesNotMatch(second, /sendMessage/);
    assert.deepEqual(state().alerts, []);
  });
});
