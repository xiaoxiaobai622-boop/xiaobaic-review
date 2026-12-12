'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import PhotoStage, { type PhotoTransform } from './PhotoStage'
import PhotoSegments from './PhotoSegments'
import type { PhotoRecord } from '@/lib/photo-library-types'

export default function PhotoComparison({ versions, initialRight, token, transform, onTransform }: {
  versions: PhotoRecord[]
  initialRight: PhotoRecord
  token: string
  transform: PhotoTransform
  onTransform: (value: PhotoTransform) => void
}) {
  const t = useTranslations('photoReview')
  const [mode, setMode] = useState(0)
  const [split, setSplit] = useState(50)
  const [leftId, setLeft] = useState(versions.find(photo => photo.id !== initialRight.id)?.id ?? initialRight.id)
  const [rightId, setRight] = useState(initialRight.id)
  const left = versions.find(photo => photo.id === leftId) ?? versions[0]
  const right = versions.find(photo => photo.id === rightId) ?? versions[1] ?? versions[0]
  const selects = [
    { label: t('leftVersion'), photo: left, onChange: setLeft },
    { label: t('rightVersion'), photo: right, onChange: setRight },
  ]
  return <div className="flex h-full min-h-0 flex-col">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-popover px-2 py-2 text-xs">
      {selects.map(({ label, photo, onChange }) => <select key={label} aria-label={label} value={photo.id} onChange={event => onChange(event.target.value)} className="rounded border border-input bg-background px-2 py-1">
        {versions.map(version => <option key={version.id} value={version.id}>{version.versionLabel}</option>)}
      </select>)}
      <PhotoSegments choices={[t('sideBySide'), t('splitSlider')]} active={mode} onChange={setMode} />
    </div>
    <div className={`relative min-h-0 flex-1 ${mode === 0 ? 'grid grid-cols-2 gap-[2px] bg-border' : ''}`}>
      <PhotoStage key={left.id} photo={left} token={token} transform={transform} onTransform={onTransform} />
      {mode === 0 ? <PhotoStage key={right.id} photo={right} token={token} transform={transform} onTransform={onTransform} /> :
        <>
          <div className="pointer-events-none absolute inset-0" style={{ clipPath: `inset(0 0 0 ${split}%)` }}>
            <PhotoStage key={right.id} photo={right} token={token} transform={transform} onTransform={onTransform} inertLayer />
          </div>
          <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow" style={{ left: `${split}%` }} />
          <label className="absolute inset-x-4 bottom-4 mx-auto flex max-w-sm items-center gap-2 rounded-full bg-black/70 px-4 py-2 text-xs text-white">
            <span>{left.versionLabel}</span>
            <input type="range" min="0" max="100" value={split} onChange={event => setSplit(Number(event.target.value))} aria-label={t('splitSlider')} className="w-full accent-white" />
            <span>{right.versionLabel}</span>
          </label>
        </>}
    </div>
  </div>
}
