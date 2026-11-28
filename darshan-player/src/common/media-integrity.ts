/** Describes the delivered immutable object, never the original upload. */
export function immutableMediaDescriptor(value: { sha256?: unknown; size?: unknown } | null | undefined): { sha256: string; size: number } | undefined {
  return value && typeof value.sha256 === 'string' && /^[a-f0-9]{64}$/.test(value.sha256) &&
    typeof value.size === 'number' && Number.isSafeInteger(value.size) && value.size > 0
    ? { sha256: value.sha256, size: value.size } : undefined
}
