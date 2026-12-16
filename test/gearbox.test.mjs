import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PREFS, normalizePrefs, selectCategories, togglePref } from '../src/prefs.js';

test('implicit: cutie mecanica, cu cheile de dinainte', () => {
  const cats = selectCategories(normalizePrefs({}));
  assert.equal(cats.length, 8);
  assert.ok(cats.every((c) => !c.key.includes('automat') && !c.servicePath.includes('BAutomatic')));
  assert.ok(cats.some((c) => c.key === 'practic-obisnuit-radautanu'));
});

test('cutie automata: practicul pe BAutomatic, teoreticul neschimbat', () => {
  const cats = selectCategories(togglePref(DEFAULT_PREFS, 'gear:automata'));
  assert.equal(cats.length, 8);
  const practic = cats.filter((c) => c.examType === 'practic');
  assert.equal(practic.length, 6);
  assert.ok(practic.every((c) => c.servicePath.endsWith('/BAutomatic') && c.key.endsWith('-automat')));
  assert.equal(cats.filter((c) => c.examType === 'teoretic').length, 2);
});

test('valoare necunoscuta: ignorata', () => {
  assert.equal(togglePref(DEFAULT_PREFS, 'gear:x').gearbox, 'mecanica');
  assert.equal(normalizePrefs({ gearbox: 'x' }).gearbox, 'mecanica');
});
