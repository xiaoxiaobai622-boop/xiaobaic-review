// Best effort, non-authoritative display preferences only. Do not put
// identity, access grants or consent defaults here. A restricted origin can
// throw before getItem is even reached, when the Storage getter is accessed.
export function readPreference(name: string): string | null {
  try {
    return window.localStorage.getItem(name)
  } catch {
    return null
  }
}

export function writePreference(name: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(name)
    else window.localStorage.setItem(name, value)
  } catch {
    // Storage may be denied or full. The component keeps its own state.
  }
}
