import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialState, packs } from '../lib/packs.js';
import { evolve, validateCase, validateRule } from '../lib/optimizer.js';
import { Store } from '../lib/store.js';

function session(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-sim-unit-'));
  const db = new Store(dir);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const state = initialState();
  state.cases = packs.inventory.cases.slice(0, 2).map(validateCase);
  db.save('s', 'work', 0, state);
  return { db, state, journal: db.journal('s', 'work', 1) };
}

function model(state, { before, after, accept = true, onSelect, terms = ['到账', '库存'] }) {
  let scored = 0;
  return async (system, data) => {
    if (system.includes('提议器'))
      return {
        rule: { terms, instruction: '复核原始业务事件与来源。', review: true },
        rationale: '估值时间偏差',
        predicted: [state.cases[0].id],
      };
    if (system.includes('选择器')) {
      onSelect?.();
      return { accept, reason: '已检查回归' };
    }
    const c = state.cases[scored % state.cases.length];
    const pass = (scored < state.cases.length ? before : after)[scored % state.cases.length];
    scored++;
    return {
      choice: data.actions.indexOf(c.options[pass ? c.answer : (c.answer + 1) % c.options.length]),
    };
  };
}

for (const [label, before, after, expect, terms] of [
  ['strict improvement', [false, true], [true, true], true],
  ['tie even when the selector requests promotion', [true, true], [true, true], false],
  ['improvement with a simultaneous regression', [false, true], [true, false], false],
  ['incidental changes for an unmatched rule', [false, true], [true, true], false, ['unmatched-word']],
])
  test(label, async (t) => {
    const { db, state, journal } = session(t);
    const result = await evolve(
      state,
      { provider: 'fixture', model: 'fixture' },
      model(state, { before, after, terms }),
      journal,
    );
    assert.equal(result.accepted, expect);
    const saved = db.load('s').state;
    assert.equal(saved.active, expect ? 1 : 0);
    assert.equal(saved.history.length, expect ? 1 : 0);
    assert.equal(db.recent('s')[0].status, 'finished');
    if (expect) {
      assert.deepEqual(saved.history[0].score, [1, 2, 2]);
      assert.equal(saved.versions[1].parent, 0);
      assert.deepEqual(saved.history[0].fixed, ['late-deposit']);
    }
  });

test('a concurrent disable wins over a stale evaluation', async (t) => {
  const { db, state, journal } = session(t);
  const query = model(state, {
    before: [false, true],
    after: [true, true],
    onSelect() {
      const row = db.load('s');
      row.state.enabled = false;
      db.save('s', 'work', row.revision, row.state);
    },
  });
  await assert.rejects(
    evolve(state, { provider: 'fixture', model: 'fixture' }, query, journal),
    /另一项操作/,
  );
  assert.equal(db.load('s').state.enabled, false);
  assert.equal(db.load('s').state.active, 0);
  assert.equal(db.recent('s')[0].status, 'failed');
});

test('the proposal is persisted before scoring and an interrupted round retains the incumbent', async (t) => {
  const { db, state, journal } = session(t);
  const query = model(state, { before: [], after: [] });
  await assert.rejects(
    evolve(
      state,
      {},
      async (system, data) => {
        if (system.includes('提议器')) return query(system, data);
        assert.equal(db.recent('s')[0].status, 'proposed');
        throw Error('interrupted');
      },
      journal,
    ),
    /interrupted/,
  );
  assert.equal(db.recent('s')[0].status, 'failed');
  assert.equal(db.load('s').state.active, 0);
});

test('reject invalid inputs before appending examples or a rule', () => {
  assert.throws(() => validateCase({ id: 'bad', prompt: 'Q', options: ['same', 'same'], answer: 1 }));
  assert.throws(() => validateRule({ terms: [], instruction: 'read', review: true }));
  assert.throws(() => initialState('other'));
});
