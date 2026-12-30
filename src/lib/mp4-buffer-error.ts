// Local MSE evidence. No HTTP outcome, error string, bytes or URI are inferred.
export type BufferIssue = {
  stage: 'mp4-append' | 'mp4-remove'
  bufferSignal: 'error' | 'abort' | 'exception'
}

type Diagnosis = BufferIssue & {
  cause: 'decode' | 'network' | 'unsupported' | 'unavailable'
  mediaErrorCode?: number
}

// A rejected SourceBuffer operation is already terminal. Chromium can set
// video.error on a subsequent task. Keep the first evidence and listen on
// this installation only. Timeout and teardown never manufacture code 3.
export function settleBufferIssue(video: HTMLVideoElement, issue: BufferIssue, send: (result: Diagnosis) => void) {
  let done = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const reset = ['emptied', 'loadstart', 'abort'] as const
  const close = () => settle()
  const read = () => settle(video.error?.code)
  function settle(mediaErrorCode?: number) {
    if (done) return
    done = true
    clearTimeout(timer)
    video.removeEventListener('error', read)
    for (const name of reset) video.removeEventListener(name, close)
    window.removeEventListener('pagehide', close)
    const cause = mediaErrorCode === 3 ? 'decode' : mediaErrorCode === 2 ? 'network'
      : mediaErrorCode === 4 ? 'unsupported' : 'unavailable'
    send({ ...issue, cause, mediaErrorCode })
  }
  if (video.error) read()
  else {
    video.addEventListener('error', read)
    for (const name of reset) video.addEventListener(name, close)
    window.addEventListener('pagehide', close)
    timer = setTimeout(read, 250)
  }
  return close
}
