// Narrowing values whose type the code can't know: what was thrown, what was parsed from a file.

/** What was thrown, as an Error: a thrown string or anything else becomes one with its text */
export function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/** A plain object, its fields still to be checked: not null, not an array */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
