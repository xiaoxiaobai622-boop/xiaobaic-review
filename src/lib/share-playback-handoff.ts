// In this document only. A hint may start a normal authenticated exchange,
// never supply a credential, choose a rendition or reset a deadline.
const listeners = new Set<(holder: string) => void>()

export function onPlaybackRetirement(listener: (holder: string) => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function notifyPlaybackRetirement(holder: unknown) {
  if (typeof holder !== 'string' || !/^[a-f0-9]{64}$/.test(holder)) return
  for (const listener of listeners) listener(holder)
}
