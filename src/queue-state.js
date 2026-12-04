/**
 * Pure queue-order logic. Kept separate from Discord and storage so it can be
 * tested without a client.
 *
 * Invariant: every user with priority appears before every user without it.
 * Within the priority block and within the normal block, the array order is
 * the queue order.
 */

export function createEmptyState() {
  return {
    entries: [],
    priorityUserIds: [],
    messageId: null,
    channelId: null,
    updatedAt: null,
  };
}

export function normalizeState(raw) {
  const state = createEmptyState();
  if (!raw || typeof raw !== 'object') return state;

  const seen = new Set();
  if (Array.isArray(raw.entries)) {
    for (const entry of raw.entries) {
      if (!entry || typeof entry.userId !== 'string' || seen.has(entry.userId)) continue;
      seen.add(entry.userId);
      state.entries.push({
        userId: entry.userId,
        username: typeof entry.username === 'string' ? entry.username : '',
        displayName: typeof entry.displayName === 'string' ? entry.displayName : '',
        ticketChannelId:
          typeof entry.ticketChannelId === 'string' ? entry.ticketChannelId : '',
        ticketChannelName:
          typeof entry.ticketChannelName === 'string' ? entry.ticketChannelName : '',
        joinedAt:
          typeof entry.joinedAt === 'string' ? entry.joinedAt : new Date().toISOString(),
      });
    }
  }

  if (Array.isArray(raw.priorityUserIds)) {
    state.priorityUserIds = [
      ...new Set(raw.priorityUserIds.filter((id) => typeof id === 'string')),
    ];
  }

  // Repair order if old state somehow stored a priority user below a normal one.
  const priorityEntries = state.entries.filter((entry) =>
    state.priorityUserIds.includes(entry.userId),
  );
  const normalEntries = state.entries.filter(
    (entry) => !state.priorityUserIds.includes(entry.userId),
  );
  state.entries = [...priorityEntries, ...normalEntries];

  state.messageId = typeof raw.messageId === 'string' ? raw.messageId : null;
  state.channelId = typeof raw.channelId === 'string' ? raw.channelId : null;
  state.updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : null;

  return state;
}

export function isPriority(state, userId) {
  return state.priorityUserIds.includes(userId);
}

function positionOf(state, userId) {
  const index = state.entries.findIndex((entry) => entry.userId === userId);
  return index === -1 ? null : index + 1;
}

/** Index just after the last priority entry (the start of the normal block). */
function priorityBlockEnd(state, ignoreUserId = null) {
  let index = 0;
  for (let i = 0; i < state.entries.length; i += 1) {
    const entry = state.entries[i];
    if (entry.userId === ignoreUserId) continue;
    if (state.priorityUserIds.includes(entry.userId)) index = i + 1;
  }
  return index;
}

/** Adds a customer to the queue, or updates their ticket if already queued. */
export function enqueueUser(state, user) {
  const existing = state.entries.find((entry) => entry.userId === user.userId);
  const priority = isPriority(state, user.userId);

  if (existing) {
    existing.username = user.username ?? existing.username;
    existing.displayName = user.displayName ?? existing.displayName;
    existing.ticketChannelId = user.ticketChannelId ?? existing.ticketChannelId;
    existing.ticketChannelName = user.ticketChannelName ?? existing.ticketChannelName;
    return { added: false, position: positionOf(state, user.userId), priority };
  }

  const entry = {
    userId: user.userId,
    username: user.username ?? '',
    displayName: user.displayName ?? '',
    ticketChannelId: user.ticketChannelId ?? '',
    ticketChannelName: user.ticketChannelName ?? '',
    joinedAt: user.joinedAt ?? new Date().toISOString(),
  };

  if (priority) {
    state.entries.splice(priorityBlockEnd(state, user.userId), 0, entry);
  } else {
    state.entries.push(entry);
  }

  return { added: true, position: positionOf(state, user.userId), priority };
}

/**
 * Grants priority. A newly prioritised customer is placed immediately after
 * the existing priority block, so the newest priority customer follows the
 * ones that were already there.
 */
export function addPriority(state, userId) {
  if (state.priorityUserIds.includes(userId)) {
    return { added: false, queued: positionOf(state, userId) !== null, position: positionOf(state, userId) };
  }

  state.priorityUserIds.push(userId);

  const entryIndex = state.entries.findIndex((entry) => entry.userId === userId);
  if (entryIndex !== -1) {
    const [entry] = state.entries.splice(entryIndex, 1);
    state.entries.splice(priorityBlockEnd(state, userId), 0, entry);
  }

  return {
    added: true,
    queued: positionOf(state, userId) !== null,
    position: positionOf(state, userId),
  };
}

/** Removes priority and moves the customer to the top of the normal block. */
export function removePriority(state, userId) {
  const index = state.priorityUserIds.indexOf(userId);
  if (index === -1) {
    return { removed: false, queued: positionOf(state, userId) !== null, position: positionOf(state, userId) };
  }

  state.priorityUserIds.splice(index, 1);

  const entryIndex = state.entries.findIndex((entry) => entry.userId === userId);
  if (entryIndex !== -1) {
    const [entry] = state.entries.splice(entryIndex, 1);
    state.entries.splice(priorityBlockEnd(state, userId), 0, entry);
  }

  return {
    removed: true,
    queued: positionOf(state, userId) !== null,
    position: positionOf(state, userId),
  };
}

/** Removes a customer from the queue but keeps any priority grant. */
export function removeEntry(state, userId) {
  const index = state.entries.findIndex((entry) => entry.userId === userId);
  if (index === -1) return { removed: false, priority: isPriority(state, userId) };

  state.entries.splice(index, 1);
  return { removed: true, priority: isPriority(state, userId) };
}

export function queueSnapshot(state) {
  return {
    entries: state.entries.map((entry) => ({ ...entry })),
    priorityUserIds: [...state.priorityUserIds],
    updatedAt: state.updatedAt,
  };
}
