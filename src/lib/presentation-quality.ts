// A project preference, an authorized path and a presented frame answer
// different questions. Only the last one establishes the displayed size.
export function validSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 65535
}

export function presentedTier(width: unknown, height: unknown) {
  if (!validSize(width) || !validSize(height)) return 'unknown'
  switch (Math.min(width, height)) {
    case 720: return '720p'
    case 1080: return '1080p'
    case 2160: return '2160p'
    default: return 'unknown'
  }
}
