import { buildQueueEmbed } from './messages.js';
import {
  addPriority,
  createEmptyState,
  enqueueUser,
  normalizeState,
  queueSnapshot,
  removeEntry,
  removePriority,
} from './queue-state.js';

/**
 * Owns the single queue embed and its persisted state. All mutations are
 * serialized so a priority command and a new order cannot clobber each other.
 */
export class QueueService {
  constructor({ client, channelId, color, store, logger = console }) {
    this.client = client;
    this.channelId = channelId;
    this.color = color;
    this.store = store;
    this.logger = logger;
    this.state = createEmptyState();
    this.chain = Promise.resolve();
    this.enabled = Boolean(channelId);
    this.ready = false;
  }

  async init() {
    if (!this.enabled) {
      this.logger.warn('[queue] QUEUE_CHANNEL_ID is not set — the queue is disabled.');
      return;
    }

    try {
      this.state = normalizeState(await this.store.read());
      this.ready = true;
      this.logger.log(
        `[queue] Loaded ${this.state.entries.length} queued customer(s), ` +
          `${this.state.priorityUserIds.length} priority user(s)`,
      );
    } catch (error) {
      // Never overwrite a state we could not read: that would wipe the queue.
      this.ready = false;
      this.logger.error(`[queue] Could not load queue state: ${error.message}`);
      return;
    }

    try {
      await this.refresh();
    } catch (error) {
      this.logger.error(`[queue] Could not render the queue: ${error.message}`);
    }
  }

  async enqueue(user) {
    if (!this.enabled || !this.ready) return null;
    return this.mutate((state) => enqueueUser(state, user));
  }

  async addPriority(userId) {
    if (!this.enabled || !this.ready) return null;
    return this.mutate((state) => addPriority(state, userId));
  }

  async removePriority(userId) {
    if (!this.enabled || !this.ready) return null;
    return this.mutate((state) => removePriority(state, userId));
  }

  async removeUser(userId) {
    if (!this.enabled || !this.ready) return null;
    return this.mutate((state) => removeEntry(state, userId));
  }

  async refreshNow() {
    if (!this.enabled) return;
    const run = this.chain.then(() => this.refresh());
    this.chain = run.catch(() => {});
    return run;
  }

  getSnapshot() {
    return queueSnapshot(this.state);
  }

  getPrioritySummary() {
    const queued = [];
    const reserved = [];

    for (const entry of this.state.entries) {
      if (!this.state.priorityUserIds.includes(entry.userId)) continue;
      queued.push({ entry, position: this.state.entries.indexOf(entry) + 1 });
    }

    const queuedIds = new Set(queued.map((item) => item.entry.userId));
    for (const userId of this.state.priorityUserIds) {
      if (!queuedIds.has(userId)) reserved.push(userId);
    }

    return { queued, reserved };
  }

  async mutate(change) {
    const run = this.chain.then(async () => {
      const result = change(this.state);
      this.state.updatedAt = new Date().toISOString();
      await this.store.write(this.state);

      try {
        await this.refresh();
      } catch (error) {
        this.logger.error(`[queue] Could not update the queue embed: ${error.message}`);
      }

      return result;
    });

    this.chain = run.catch(() => {});
    return run;
  }

  async refresh() {
    if (!this.enabled) return;

    const channel = await this.client.channels.fetch(this.channelId).catch(() => null);
    if (!channel?.isTextBased()) {
      throw new Error(`queue channel ${this.channelId} is unavailable`);
    }

    const embed = buildQueueEmbed({
      color: this.color,
      entries: this.state.entries,
      priorityUserIds: this.state.priorityUserIds,
      updatedAt: this.state.updatedAt,
    });

    if (this.state.messageId && this.state.channelId === channel.id) {
      const existing = await channel.messages
        .fetch(this.state.messageId)
        .catch(() => null);

      if (existing) {
        await existing.edit({
          embeds: [embed],
          allowedMentions: { parse: [] },
        });
        return;
      }
    }

    const message = await channel.send({
      embeds: [embed],
      allowedMentions: { parse: [] },
    });

    this.state.messageId = message.id;
    this.state.channelId = channel.id;
    await this.store.write(this.state);
  }
}
