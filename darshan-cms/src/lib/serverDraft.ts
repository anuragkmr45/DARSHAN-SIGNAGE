const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
export const equalDraft = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, i) => equalDraft(value, b[i]));
  return object(a) && object(b) && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => Object.prototype.hasOwnProperty.call(b, key) && equalDraft(a[key], b[key]));
};

/** Adopt canonical clean fields; preserve independently edited fields, recursively. */
export function mergeServerDraft<T>(current: T, baseline: T, incoming: T): T {
  if (equalDraft(current, baseline)) return incoming;
  if (!object(current) || !object(baseline) || !object(incoming)) return current;
  const next: Record<string, unknown> = { ...current };
  for (const key of new Set([...Object.keys(baseline), ...Object.keys(incoming)])) {
    if (!Object.prototype.hasOwnProperty.call(incoming, key) && equalDraft(current[key], baseline[key])) delete next[key];
    else next[key] = mergeServerDraft(current[key], baseline[key], incoming[key]);
  }
  return next as T;
}
