'use client'

import { useEffect, useRef } from 'react'
import { tutorialReader } from '@/lib/tutorial-reader'

type Props = { revision: string; title: string; poster: string }

export default function TutorialVideo({ revision, title, poster }: Props) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (ref.current) return tutorialReader(ref.current, revision)
  }, [revision])

  // Resolve support before installing any src. An eager SSR source would
  // start the open-ended redirect before the verified reader can own it.
  return (
    <video ref={ref} controls playsInline preload="metadata" poster={poster} aria-label={title} />
  )
}
