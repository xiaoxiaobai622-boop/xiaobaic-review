// Keep the existing five-second transfer budget for the authorization check
// and replacement. Explicit browser offline time has its own finite wait,
// without issuing a request. No extra attempts on repeated online events.
export function retryWindow(
  video: HTMLVideoElement, delay: number,
  prepare: (signal: AbortSignal) => Promise<void>,
  retry: () => void, exhausted: () => void,
) {
  const controller = new AbortController()
  const started = performance.now()
  let deadline = started + 5000
  const target = started + delay
  let timer: ReturnType<typeof setTimeout> | undefined
  let interrupted = false, preparing = false, issued = false, paused = false
  const offline = () => typeof window !== 'undefined' && navigator.onLine === false
  const lost = () => {
    if (interrupted || preparing || issued) return
    interrupted = true
    deadline = started + 10000
    clearTimeout(until)
    until = setTimeout(exhausted, Math.max(1, deadline - performance.now()))
  }
  const pause = () => { paused = true }
  const play = () => { paused = false; evaluate() }
  const detach = () => {
    clearTimeout(timer)
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', evaluate)
      window.removeEventListener('offline', lost)
    }
    video.removeEventListener?.('pause', pause)
    video.removeEventListener?.('play', play)
  }
  let until = setTimeout(exhausted, 5000)
  const cancel = () => {
    clearTimeout(until)
    controller.abort()
    detach()
  }
  function evaluate() {
    if (controller.signal.aborted || preparing || issued) return
    clearTimeout(timer)
    const now = performance.now()
    if (now >= deadline || video.error) { exhausted(); return }
    if (offline()) lost()
    if (now < target) { timer = setTimeout(evaluate, Math.ceil(target - now)); return }
    // Do not turn a user pause into play. A page initially preloading
    // metadata is allowed to complete its existing authorized request.
    if (offline() || (interrupted && paused)) return
    const commit = () => {
      if (controller.signal.aborted) return
      if (performance.now() >= deadline || video.error || offline() || (interrupted && paused)) {
        exhausted()
        return
      }
      issued = true
      detach()
      retry()
    }
    if (!interrupted) { commit(); return }
    preparing = true
    deadline = now + 5000
    clearTimeout(until)
    until = setTimeout(exhausted, 5000)
    void prepare(controller.signal).then(commit, () => {
      if (!controller.signal.aborted) exhausted()
    })
  }
  if (typeof window !== 'undefined') {
    if (offline()) lost()
    window.addEventListener('online', evaluate)
    window.addEventListener('offline', lost)
  }
  video.addEventListener?.('pause', pause)
  video.addEventListener?.('play', play)
  timer = setTimeout(evaluate, delay)
  return cancel
}
