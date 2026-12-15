import assert from 'node:assert/strict';
import { removeMatchingSittings } from '../src/lib/now-model.js';
import { classifySay, learnFromSay, projectIncome, scoreBoard } from '../src/lib/now-score.js';
import { defaultValues } from '../src/lib/now-values.js';

const now = new Date('2026-09-27T16:00:00Z');
const values = defaultValues();
const tax = {
  id: 'tax',
  status: 'open',
  deadline: '2026-04-15',
  outcome: 'File taxes before a late bill becomes a lien',
  commitment: { title: 'file taxes', owner: 'you', state: 'nominated' },
  checklist: [],
};
const van = {
  id: 'van',
  status: 'open',
  outcome: 'The van door, lights, window, desk, and AC',
  commitment: { title: 'Ambo build', owner: 'you', state: 'nominated' },
  checklist: [],
};
const goal = {
  id: 'g',
  kind: 'floor',
  statement: 'File taxes before a late bill becomes a lien',
  due: '2026-04-15',
  stake: { text: 'The penalty is 5% of the tax due for each month the return is late.' },
};
const board = scoreBoard([van, tax], [goal], values, now);
assert.ok(board.tallies.tax.tally > board.tallies.van.tally, 'a filing with a penalty outranks the van');
assert.match(board.tallies.tax.reason, /penalty|filing|Money|due/i);

const ranked = classifySay('taxes matter more than the van', null);
assert.equal(ranked.kind, 'rank');
const learned = learnFromSay(values, ranked, [tax, van]);
assert.ok(learned.boosts.some((row) => /tax/i.test(row.phrase) && row.amount > 0));

const task = classifySay('remind me to call the dentist', { prompt: 'What date?' });
assert.equal(task.kind, 'task');
const answer = classifySay('April 2, and the bill is the problem if it slips', { prompt: 'What date does Kaiser need?' });
assert.equal(answer.kind, 'answer');
const drop = classifySay('delete call the dentist task.', { prompt: 'What date does this need to be done?' });
assert.equal(drop.kind, 'drop');
assert.equal(drop.target, 'call the dentist');
const boardState = {
  pin: null,
  parents: [tax, van],
  holes: [{ id: 'h', open: true, fills: { parentId: 'tax' } }],
  inbox: [{
    id: 'in',
    note: 'call the dentist',
    draft: {
      id: 'd',
      commitment: { title: 'call the dentist' },
      checklist: [{ text: 'Find the number' }, { text: 'call the dentist' }],
      steps: [],
    },
  }],
};
const gone = removeMatchingSittings(boardState, drop.target, '');
assert.equal(boardState.inbox.length, 0);
assert.equal(boardState.parents.length, 2);
assert.match(gone.reply, /deleted “call the dentist” and its 2 steps/);
const money = classifySay('I made $1200 so far this year', null);
assert.equal(money.kind, 'money');
assert.equal(money.direction, 'in');

const finance = projectIncome(
  board,
  [{ id: 'aim', kind: 'aim', statement: 'make money', signal: { label: 'dollars received' }, target: { value: 50000 } }],
  [{ goalId: 'aim', at: '2026-06-01T00:00:00Z', value: 1200 }],
  values,
  now,
);
assert.equal(finance.received, 1200);
assert.equal(finance.target, 50000);
assert.ok(finance.pace > 1200);

console.log('test-now-score: ok');
