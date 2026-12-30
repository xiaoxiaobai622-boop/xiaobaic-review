import { strict as assert } from 'node:assert'
import { readPreference, writePreference } from '../src/lib/optional-preferences'
import { readStoredTheme } from '../src/lib/theme'
import { loadShareToken, readShareTokenRaw, saveShareToken, subscribeShareToken } from '../src/lib/share-token-store'

// Isolate browser globals. No cookies, storage, network or actual grants.
const props = ['window', 'localStorage', 'sessionStorage'] as const
const original = props.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
const denied = () => { throw new DOMException('Disabled by site policy', 'SecurityError') }
const quota = () => { throw new DOMException('Full', 'QuotaExceededError') }
const store = new Map<string, string>()
const working = {
  getItem: (name: string) => store.get(name) ?? null,
  setItem: (name: string, value: string) => { store.set(name, value) },
  removeItem: (name: string) => { store.delete(name) },
}
try {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: globalThis })
  for (const key of ['localStorage', 'sessionStorage']) Object.defineProperty(globalThis, key, { configurable: true, get: denied })
  const seen: (string | null)[] = []
  const other: (string | null)[] = []
  const unsubscribe = subscribeShareToken('a', value => seen.push(value))
  const finish = subscribeShareToken('b', value => other.push(value))
  for (const fault of ['getter', 'read', 'quota']) {
    if (fault !== 'getter') {
      const limited = { getItem: fault === 'read' ? denied : working.getItem, setItem: quota, removeItem: quota }
      for (const key of ['localStorage', 'sessionStorage']) {
        Object.defineProperty(globalThis, key, { configurable: true, value: limited })
      }
    }
    seen.length = 0
    assert.equal(readStoredTheme(), null)
    writePreference('theme', 'light')
    writePreference('brandingLogoUrl', null)
    assert.equal(readPreference('shareLanguage'), null)
    assert.equal(readPreference('vt-privacy-accepted'), null)
    saveShareToken('a', 'server-rotation')
    assert.equal(loadShareToken('a'), null)
    assert.equal(readShareTokenRaw('a'), null)
    saveShareToken('a', null)
    assert.deepEqual(seen, ['server-rotation', null])
    assert.deepEqual(other, [])
    assert.equal(store.size, 0)
    console.log('PASS', fault)
  }
  unsubscribe()
  finish()
  saveShareToken('a', 'after-unmount')
  assert.deepEqual(seen, ['server-rotation', null])
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: working })
  writePreference('theme', 'mint')
  assert.equal(readStoredTheme(), 'mint')
  writePreference('theme', 'invalid')
  assert.equal(readStoredTheme(), null)
  writePreference('theme', null)
  assert.equal(store.size, 0)
  console.log('PASS normal preferences and subscriber teardown')
} finally {
  props.forEach((name, i) => {
    const descriptor = original[i]
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  })
}
