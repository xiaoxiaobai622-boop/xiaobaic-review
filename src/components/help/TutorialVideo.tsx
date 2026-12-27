'use client'

import { useCallback, useEffect, useRef } from 'react'
import { reportPlaybackFailure } from '@/lib/playback-telemetry'

type Props = { revision: string; title: string; poster: string }

export default function TutorialVideo({ revision, title, poster }: Props) {
  const ref = useRef<HTMLVideoElement>(null)
  const reported = useRef(false)
  const report = useCallback((target: 'source' | 'video') => {
    const video = ref.current
    if (!video || reported.current || video.error?.code === 1) return
    reported.current = true
    const mediaErrorCode = video.error?.code
    // A failed <source> can leave video.error null. Never probe or replay the file.
    const url = video.querySelector('source')?.src
    const entries = url ? performance.getEntriesByName(url, 'resource') : []
    const status = entries.length === 1 ? (entries[0] as PerformanceResourceTiming).responseStatus : undefined
    const httpStatus = status && status >= 400 && status <= 599 ? status : undefined
    reportPlaybackFailure({
      videoId: 'help-tutorial-' + revision.slice(0, 12),
      quality: '2160p',
      errorTarget: target,
      cause: mediaErrorCode === 3 ? 'decode' : httpStatus === 401 || httpStatus === 403 ? 'auth'
        : httpStatus ? 'unavailable' : mediaErrorCode === 2 ? 'network' : 'unknown',
      mediaErrorCode, httpStatus, recovered: false, fallback: false,
    })
  }, [revision])

  useEffect(() => {
    // SSR can finish (and fail) the metadata request before hydration.
    const video = ref.current
    if (video?.error) report('video')
    else if (video?.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) report('source')
  }, [report])

  return (
    <video ref={ref} controls playsInline preload="metadata" poster={poster} aria-label={title}
      onError={() => report('video')}>
      <source src={'/api/help/tutorial/video?v=' + revision} type="video/mp4" onError={() => report('source')} />
    </video>
  )
}
