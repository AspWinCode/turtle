export const CODELAB_ORIGIN = 'https://codelab.tirskix.space';
const MAX_ALIASES = 16;
const TASK_ID = /^[1-9][0-9]{0,15}$/;

export const taskStoragePrefix = (taskId: string | null): string =>
  taskId ? `turtle:task:${taskId}:` : 'turtle:';

interface DraftMigration {
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  taskId: string | null;
  rawAliases: string | null;
  embedded: boolean;
  referrer: string;
}

export function restoreEarlierTaskDraft({
  storage, taskId, rawAliases, embedded, referrer,
}: DraftMigration): void {
  if (!taskId || !TASK_ID.test(taskId) || !rawAliases || !embedded) return;
  let parentOrigin: string;
  try {
    parentOrigin = new URL(referrer).origin;
  } catch {
    return;
  }
  if (parentOrigin !== CODELAB_ORIGIN || rawAliases.length > MAX_ALIASES * 17) return;

  const ids = rawAliases.split(',');
  if (ids.length > MAX_ALIASES || ids.some((id) => !TASK_ID.test(id) || id === taskId)
    || new Set(ids).size !== ids.length) return;

  const prefix = taskStoragePrefix(taskId);
  const fields = ['code', 'blocks-xml'] as const;
  try {
    // A saved empty string is intentional; a current version always wins.
    if (fields.some((field) => storage.getItem(prefix + field) !== null)) return;

    for (const id of ids) {
      const earlier = taskStoragePrefix(id);
      const values = fields.map((field) => storage.getItem(earlier + field));
      if (values.every((value) => value === null)) continue;

      // Copy from one ancestor only. Keep the original data for old tabs and
      // rollback, and never write any value over an existing current draft.
      fields.forEach((field, index) => {
        const value = values[index];
        if (value !== null && storage.getItem(prefix + field) === null) {
          storage.setItem(prefix + field, value);
        }
      });
      return;
    }
  } catch {
    // Quota/blocked storage should not prevent opening the editor.
  }
}
