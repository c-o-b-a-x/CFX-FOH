import { promises as fs } from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const KEY = 'cfx-order-queue';
const TIMEOUT_MS = 10_000;

class UpstashStore {
  constructor(url, token) {
    this.url = url.replace(/\/+$/, '');
    this.token = token;
  }

  headers() {
    return {
      Authorization: `Bearer ${this.token}`,
      'Content-Type': 'application/json',
    };
  }

  async read() {
    const response = await fetch(`${this.url}/get/${KEY}`, {
      headers: this.headers(),
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Upstash GET failed (HTTP ${response.status})`);
    }
    const body = await response.json();
    if (body.result === null || body.result === undefined) return null;
    return typeof body.result === 'string' ? JSON.parse(body.result) : body.result;
  }

  async write(state) {
    const response = await fetch(this.url, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(['SET', KEY, JSON.stringify(state)]),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Upstash SET failed (HTTP ${response.status})`);
    }
  }
}

class FileStore {
  constructor(file) {
    this.file = file;
  }

  async read() {
    try {
      return JSON.parse(await fs.readFile(this.file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async write(state) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(state, null, 2), 'utf8');
  }
}

export function createQueueStore() {
  if (config.upstashUrl && config.upstashToken) {
    console.log('[queue] Using Upstash Redis for persistence');
    return new UpstashStore(config.upstashUrl, config.upstashToken);
  }

  console.warn(
    '[queue] UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are not set. ' +
      'Queue state will be stored in data/queue.json and will be lost when the host restarts.',
  );
  return new FileStore(path.resolve('data/queue.json'));
}
