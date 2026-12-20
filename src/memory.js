import { FileMemoryStore } from '@future-agi/omega-memory';
import { ensureDir } from './util.js';
import { dirname } from 'node:path';

export const WORKSPACE_ID = 'nightcrew';

function metadataOf(record) {
  const metadata = record?.metadata;
  return metadata !== null && typeof metadata === 'object' ? metadata : {};
}

/**
 * Small wrapper over Omega's FileMemoryStore. The crew remembers which findings were
 * already handed to a human or failed in Tirion, so every 30-minute pass does not repeat
 * the same work or the same model spend.
 */
export function createNightMemory({ filePath }) {
  if (!filePath) {
    return {
      store: null,
      listKnown: async () => [],
      remember: async () => null
    };
  }
  ensureDir(dirname(filePath));
  const store = new FileMemoryStore(filePath);

  async function listKnown() {
    try {
      const records = await store.list('workspace', { workspaceId: WORKSPACE_ID });
      const latest = new Map();
      for (const record of records) {
        const metadata = metadataOf(record);
        if (typeof metadata.itemId !== 'string' || typeof metadata.state !== 'string') continue;
        const previous = latest.get(metadata.itemId);
        if (!previous || String(record.updatedAt ?? '') >= String(previous.updatedAt ?? '')) {
          latest.set(metadata.itemId, {
            itemId: metadata.itemId,
            state: metadata.state,
            note: typeof metadata.note === 'string' ? metadata.note : '',
            updatedAt: record.updatedAt
          });
        }
      }
      return [...latest.values()].sort((a, b) => a.itemId.localeCompare(b.itemId));
    } catch {
      return [];
    }
  }

  async function remember(itemId, state, note = '') {
    try {
      const notePart = note ? `: ${note}` : '';
      const content = `${itemId} — ${state}${notePart}`.slice(0, 600);
      const record = await store.put({
        kind: 'working',
        scope: 'workspace',
        workspaceId: WORKSPACE_ID,
        content,
        tags: ['nightcrew', state],
        importance: 0.5,
        metadata: { itemId, state, note: note.slice(0, 300) }
      });
      return record.id;
    } catch {
      return null;
    }
  }

  return { store, listKnown, remember };
}
