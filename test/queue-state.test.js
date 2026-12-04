import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addPriority,
  createEmptyState,
  enqueueUser,
  normalizeState,
  removeEntry,
  removePriority,
} from '../src/queue-state.js';
import { buildQueueEmbed } from '../src/messages.js';

const user = (id) => ({
  userId: id,
  username: `user${id}`,
  displayName: `User ${id}`,
  ticketChannelId: `channel-${id}`,
  ticketChannelName: `ticket-${id}`,
});

const ids = (state) => state.entries.map((entry) => entry.userId);

test('new customers join the back of the normal queue', () => {
  const state = createEmptyState();
  enqueueUser(state, user('1'));
  enqueueUser(state, user('2'));

  assert.deepEqual(ids(state), ['1', '2']);
});

test('a priority customer goes in front of the normal queue', () => {
  const state = createEmptyState();
  enqueueUser(state, user('1'));
  addPriority(state, '2');
  const result = enqueueUser(state, user('2'));

  assert.deepEqual(ids(state), ['2', '1']);
  assert.equal(result.position, 1);
  assert.equal(result.priority, true);
});

test('the newest priority customer goes right after existing priority customers', () => {
  const state = createEmptyState();
  enqueueUser(state, user('1'));
  addPriority(state, '2');
  enqueueUser(state, user('2'));
  addPriority(state, '3');
  enqueueUser(state, user('3'));

  assert.deepEqual(ids(state), ['2', '3', '1']);
});

test('granting priority to a queued customer moves them below existing priority', () => {
  const state = createEmptyState();
  enqueueUser(state, user('1'));
  enqueueUser(state, user('2'));
  addPriority(state, '1');

  assert.deepEqual(ids(state), ['1', '2']);

  const result = addPriority(state, '2');
  assert.deepEqual(ids(state), ['1', '2']);
  assert.equal(result.queued, true);
  assert.equal(result.position, 2);
});

test('removing priority moves the customer to the top of the normal queue', () => {
  const state = createEmptyState();
  addPriority(state, '1');
  addPriority(state, '2');
  enqueueUser(state, user('1'));
  enqueueUser(state, user('2'));
  enqueueUser(state, user('3'));

  assert.deepEqual(ids(state), ['1', '2', '3']);

  removePriority(state, '1');
  assert.deepEqual(ids(state), ['2', '1', '3']);
});

test('re-adding an existing priority customer does not move them', () => {
  const state = createEmptyState();
  addPriority(state, '1');
  addPriority(state, '2');
  enqueueUser(state, user('1'));
  enqueueUser(state, user('2'));
  enqueueUser(state, user('3'));

  const result = addPriority(state, '1');
  assert.deepEqual(ids(state), ['1', '2', '3']);
  assert.equal(result.added, false);
});

test('re-ordering an existing customer updates without duplicating', () => {
  const state = createEmptyState();
  enqueueUser(state, user('1'));
  enqueueUser(state, user('2'));

  const result = enqueueUser(state, {
    ...user('1'),
    ticketChannelName: 'ticket-new',
  });

  assert.deepEqual(ids(state), ['1', '2']);
  assert.equal(result.added, false);
  assert.equal(state.entries[0].ticketChannelName, 'ticket-new');
});

test('removing a queue entry keeps their priority grant', () => {
  const state = createEmptyState();
  addPriority(state, '1');
  enqueueUser(state, user('1'));
  enqueueUser(state, user('2'));

  const result = removeEntry(state, '1');
  assert.equal(result.removed, true);
  assert.equal(result.priority, true);
  assert.deepEqual(ids(state), ['2']);

  const again = enqueueUser(state, user('1'));
  assert.deepEqual(ids(state), ['1', '2']);
  assert.equal(again.priority, true);
});

test('normalizing repairs priority entries stored below normal entries', () => {
  const state = normalizeState({
    entries: [user('1'), user('2'), user('3')],
    priorityUserIds: ['3'],
  });

  assert.deepEqual(ids(state), ['3', '1', '2']);
});

test('queue embed stars priority customers and numbers the list', () => {
  const embed = buildQueueEmbed({
    color: 0,
    entries: [user('2'), user('1')],
    priorityUserIds: ['2'],
    updatedAt: new Date().toISOString(),
  }).toJSON();

  assert.match(embed.description, /⭐ \*\*1\.\*\* <@2>/);
  assert.match(embed.description, /\*\*2\.\*\* <@1>/);
});
