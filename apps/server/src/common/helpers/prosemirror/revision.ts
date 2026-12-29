import { createHash } from 'node:crypto';

/**
 * Fingerprint of a ProseMirror document, used to detect that a page changed
 * between a read and a write. Object keys are sorted, so the same document
 * gives the same value no matter how its JSON was produced.
 */
export function getProsemirrorRevision(prosemirrorJson: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(sortKeys(prosemirrorJson)) ?? '')
    .digest('hex')
    .slice(0, 32);
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, sortKeys(item)]),
    );
  }
  return value;
}
