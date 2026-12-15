import assert from 'node:assert/strict';
import { applyPlaceCatalog, buildContext, distanceKm, parentFits } from '../src/lib/now-place.js';
import { foldCallRequest } from '../src/lib/now-model.js';

const home = { lat: 37.848, lon: -122.253 };
const ny = { lat: 40.75, lon: -73.99 };
assert.ok(distanceKm(home.lat, home.lon, ny.lat, ny.lon) > 40);

const awayComputer = buildContext({ home, place: { ...ny, shortLabel: 'New York' }, device: 'computer', ambo: false });
assert.equal(awayComputer.atHome, false);
assert.equal(awayComputer.onComputer, true);

const phone = buildContext({ home, place: { ...ny, shortLabel: 'New York' }, device: 'phone', ambo: false });
const computerTask = { where: 'anywhere', device: 'computer', commitment: { title: 'file taxes' } };
const phoneTask = { where: 'anywhere', device: 'phone', commitment: { title: 'Kaiser' } };
const vanTask = { where: 'van', tag: 'ambo', device: 'either', commitment: { title: 'Install side lights' } };
assert.equal(parentFits(computerTask, phone), false);
assert.equal(parentFits(phoneTask, phone), true);
assert.equal(parentFits(vanTask, awayComputer), false);
assert.equal(parentFits(computerTask, awayComputer), true);
const ambo = buildContext({ home, place: home, device: 'computer', ambo: true });
assert.equal(parentFits(vanTask, ambo), true);
assert.equal(parentFits(computerTask, ambo), false);

const state = {
  pin: { commitmentId: 'oil-c' },
  holes: [],
  incubator: [],
  parents: [
    { id: 'oil', commitment: { id: 'oil-c', title: 'Change the oil' }, type: 'errand', checklist: [] },
    { id: 'couch', commitment: { id: 'c', title: 'Couch on risers' }, type: 'errand', checklist: [] },
    {
      id: 'ambo',
      commitment: { id: 'a', title: 'Ambo build' },
      type: 'errand',
      checklist: [{ text: 'Install side lights', who: 'you' }, { text: 'AC system', who: 'you' }],
      steps: [],
    },
    { id: 'idea', type: 'inquiry', commitment: { id: 'i', title: 'Which business idea is worth a year?' }, question: 'Which idea?' },
    { id: 'kaiser', type: 'errand', commitment: { id: 'k', title: 'Kaiser appointment and bill' }, checklist: [] },
  ],
};
applyPlaceCatalog(state);
assert.equal(state.placeApplied, true);
assert.ok(!state.parents.some((parent) => /oil|couch|ambo build|business idea/i.test(parent.commitment.title)));
assert.equal(state.pin, null);
assert.equal(state.parents.filter((parent) => parent.tag === 'ambo').length, 2);
assert.equal(state.parents.find((parent) => /kaiser/i.test(parent.commitment.title)).device, 'phone');
assert.ok(state.incubator.some((idea) => /business idea/i.test(idea.title)));

const call = foldCallRequest({
  type: 'errand',
  note: 'I need to call them',
  checklist: [{ text: 'Pay the bill', who: 'you' }],
});
assert.ok(call.checklist.some((step) => /Find the number/i.test(step.text) && step.who === 'agent'));

console.log('test-now-place: ok');
