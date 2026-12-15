import assert from 'node:assert/strict';
import { planNowImport } from '../src/lib/now-executive.js';

const plan = planNowImport(
  [
    { id: '109', text: 'Taxes', projectKey: 'tomorrow' },
    { id: '117', text: 'Taxes', projectKey: 'finances' },
    { id: '108', text: 'Close bank account', projectKey: 'tomorrow' },
    { id: '106', text: 'Set up new bank (you canceled lili', projectKey: 'tomorrow' },
    { id: '116', text: 'Oscar - Africa project', projectKey: 'clients/contractors' },
    { id: '115', text: 'Oscar makerfarm project', projectKey: 'clients/contractors' },
    { id: '97', text: 'Drop everything - do your portfolio, revamp linked in', projectKey: 'today admin' },
  ],
  [{ id: 'p-tax', outcome: 'file taxes', commitment: { title: 'file taxes' }, sourceTaskIds: [] }],
);

const tax = plan.attach.find((row) => row.parentId === 'p-tax');
assert.ok(tax, 'tax tasks join the sitting that already exists');
assert.deepEqual(tax.taskIds.sort(), ['109', '117']);

const banks = plan.create.find((row) => row.commitment.title === 'Move the bank accounts');
assert.ok(banks, 'bank tasks become one sitting');
assert.deepEqual(banks.sourceTaskIds.sort(), ['106', '108']);
assert.ok(banks.checklist.some((step) => step.who === 'agent' && step.approval === 'waiting'));

const oscar = plan.create.find((row) => row.commitment.title === 'Oscar projects');
assert.deepEqual(oscar.sourceTaskIds.sort(), ['115', '116']);

const career = plan.create.find((row) => row.priority === 1);
assert.equal(career.commitment.title, 'Portfolio and public profiles');

const again = planNowImport(
  [{ id: '109', text: 'Taxes', projectKey: 'tomorrow' }],
  [{ id: 'p-tax', outcome: 'file taxes', commitment: { title: 'file taxes' }, sourceTaskIds: ['109', '117'] }],
);
assert.equal(again.attach.length, 1);

console.log('test-now-executive: ok');
