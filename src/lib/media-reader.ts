// Decide before setting src. Do not wait for a controller if registration
// is explicitly blocked by the browser or its embedding context.
let checking: Promise<boolean> | undefined
export async function hasMediaReader() {
  try {
    if (typeof window === 'undefined' || !window.isSecureContext || !navigator.serviceWorker ||
        !globalThis.crypto?.subtle || typeof MessageChannel !== 'function') return false
    if (checking) return checking
    const sw = navigator.serviceWorker
    checking = new Promise<boolean>(resolve => {
      let finished = false
      let upgrading = false
      let port: MessagePort | undefined
      const timer = setTimeout(() => finish(false), 1600)
      const finish = (ok: boolean) => {
        if (finished) return
        finished = true
        port?.close()
        sw.removeEventListener('controllerchange', probe)
        clearTimeout(timer)
        resolve(ok)
      }
      const update = async () => {
        if (finished || upgrading) return
        upgrading = true
        try {
          const existing = sw.controller
          const reg = await sw.register('/sw.js', { scope: '/', updateViaCache: 'none' })
          if (!reg) { finish(false); return }
          if (existing && existing === sw.controller && !reg.installing && !reg.waiting) await reg.update()
          if (!finished && sw.controller) probe()
        } catch { finish(false) }
      }
      const probe = () => {
        if (finished) return
        const controller = sw.controller
        if (!controller) { void update(); return }
        try {
          const channel = new MessageChannel()
          port?.close()
          port = channel.port1
          port.onmessage = event => {
            if (controller === sw.controller && event.data === 'media-range-v2') finish(true)
          }
          controller.postMessage('media-range-capability-v2', [channel.port2])
        } catch { finish(false) }
      }
      sw.addEventListener('controllerchange', probe)
      probe()
      if (!upgrading) setTimeout(() => { void update() }, 100)
    }).finally(() => { checking = undefined })
    return await checking
  } catch { return false }
}
