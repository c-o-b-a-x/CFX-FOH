import test from 'node:test';
import assert from 'node:assert/strict';
import { QueueService } from '../src/queue.js';

class MemoryStore {
  constructor() {
    this.state = null;
  }

  async read() {
    return this.state ? structuredClone(this.state) : null;
  }

  async write(state) {
    this.state = structuredClone(state);
  }
}

function makeChannel() {
  const messages = new Map();
  let nextId = 1;

  return {
    id: 'queue-channel',
    isTextBased: () => true,
    messages: {
      async fetch(id) {
        return messages.get(id) ?? null;
      },
    },
    async send(payload) {
      const message = {
        id: `m${nextId++}`,
        payload,
        async edit(nextPayload) {
          this.payload = nextPayload;
        },
      };
      messages.set(message.id, message);
      return message;
    },
    _messages: messages,
  };
}

function makeService() {
  const channel = makeChannel();
  const store = new MemoryStore();
  const logger = { log() {}, warn() {}, error() {} };
  const client = {
    channels: {
      async fetch(id) {
        return id === channel.id ? channel : null;
      },
    },
  };

  return {
    channel,
    store,
    service: new QueueService({
      client,
      channelId: channel.id,
      color: 0xf1c40f,
      store,
      logger,
    }),
  };
}

const customer = (id) => ({
  userId: id,
  username: `user${id}`,
  displayName: `User ${id}`,
  ticketChannelId: `ticket-channel-${id}`,
  ticketChannelName: `ticket-${id}`,
  joinedAt: new Date().toISOString(),
});

test('init posts one queue embed and stores its message id', async () => {
  const { channel, store, service } = makeService();
  await service.init();

  assert.equal(channel._messages.size, 1);
  assert.equal(store.state.messageId, 'm1');
  assert.equal(service.ready, true);
});

test('enqueue updates the existing queue message instead of posting another', async () => {
  const { channel, store, service } = makeService();
  await service.init();

  const result = await service.enqueue(customer('1'));

  assert.equal(result.position, 1);
  assert.equal(channel._messages.size, 1);
  assert.equal(store.state.entries.length, 1);

  const payload = [...channel._messages.values()][0].payload;
  assert.match(payload.embeds[0].toJSON().description, /<@1>/);
});

test('priority customers are starred and ordered above normal customers', async () => {
  const { channel, service } = makeService();
  await service.init();

  await service.enqueue(customer('1'));
  await service.addPriority('2');
  await service.enqueue(customer('2'));

  const payload = [...channel._messages.values()][0].payload;
  const description = payload.embeds[0].toJSON().description;
  const lines = description.split('\n');

  assert.match(lines[0], /⭐ \*\*1\.\*\* <@2>/);
  assert.match(lines[1], /\*\*2\.\*\* <@1>/);
});

test('removing a user leaves the queue and keeps the priority grant', async () => {
  const { store, service } = makeService();
  await service.init();

  await service.addPriority('1');
  await service.enqueue(customer('1'));
  const result = await service.removeUser('1');

  assert.equal(result.removed, true);
  assert.equal(result.priority, true);
  assert.equal(store.state.entries.length, 0);
  assert.deepEqual(store.state.priorityUserIds, ['1']);
});
