'use client'

import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { ImageOff } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { getContainedMediaRect, renderAnnotationShape } from '@/components/AnnotationCanvas'
import { photoContentUrl, type PhotoRecord } from '@/lib/photo-library-types'
import type { Point, Shape } from '@/types/annotations'

export type PhotoTransform = { zoom: number; x: number; y: number; actual?: boolean }
export const FIT_PHOTO: PhotoTransform = { zoom: 1, x: 0, y: 0 }
export const photoZoom = (value: number) => Math.min(4, Math.max(0.25, value))

export default function PhotoStage({ photo, token, transform, onTransform, shapes = [], drawing, inertLayer = false }: {
  photo: PhotoRecord
  token: string
  transform: PhotoTransform
  onTransform: (next: PhotoTransform) => void
  shapes?: Shape[]
  drawing?: { start: (point: Point) => void; move: (point: Point) => void; end: () => void }
  inertLayer?: boolean
}) {
  const t = useTranslations('photoReview')
  const frame = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; origin: PhotoTransform } | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [natural, setNatural] = useState({ width: photo.width ?? 0, height: photo.height ?? 0 })
  const [previewReady, setPreviewReady] = useState(false)
  const latest = useRef({ transform, onTransform })
  useEffect(() => { latest.current = { transform, onTransform } }, [transform, onTransform])
  useEffect(() => {
    const node = frame.current
    if (!node) return
    const resize = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    resize.observe(node)
    function wheel(event: WheelEvent) {
      if (inertLayer) return
      event.preventDefault()
      const { transform, onTransform } = latest.current
      const zoom = photoZoom(transform.zoom * Math.exp(-event.deltaY * 0.0025))
      if (!node) return
      const bounds = node.getBoundingClientRect()
      const x = (event.clientX - bounds.left) / bounds.width - 0.5
      const y = (event.clientY - bounds.top) / bounds.height - 0.5
      const ratio = zoom / transform.zoom
      onTransform({ ...transform, zoom, x: x + (transform.x - x) * ratio, y: y + (transform.y - y) * ratio })
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => { resize.disconnect(); node.removeEventListener('wheel', wheel) }
  }, [inertLayer])

  const fitted = getContainedMediaRect(natural.width, natural.height, size.width, size.height)
  const width = (transform.actual ? natural.width : fitted?.width ?? 0) * transform.zoom
  const height = (transform.actual ? natural.height : fitted?.height ?? 0) * transform.zoom
  const clamp = (value: number) => Math.max(0, Math.min(1, value))
  function pointerPoint(event: PointerEvent): Point {
    const rect = image.current?.getBoundingClientRect()
    return rect && rect.width > 0 && rect.height > 0
      ? { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) }
      : { x: 0, y: 0 }
  }
  const drawingInProgress = useRef(false)
  const finish = () => {
    if (drawingInProgress.current) drawing?.end()
    drawingInProgress.current = false
    drag.current = null
  }

  return <div ref={frame} className={`relative h-full min-h-0 w-full overflow-hidden bg-[#17191d] ${drawing ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'} ${inertLayer ? 'pointer-events-none' : 'touch-none'}`} aria-hidden={inertLayer || undefined}
    onPointerDown={event => {
      if (event.button !== 0 || (drawing && !(event.target instanceof Node && image.current?.contains(event.target)))) return
      event.currentTarget.setPointerCapture(event.pointerId)
      if (drawing) { drawingInProgress.current = true; drawing.start(pointerPoint(event)) }
      else drag.current = { x: event.clientX, y: event.clientY, origin: transform }
    }}
    onPointerMove={event => {
      if (drawingInProgress.current) drawing?.move(pointerPoint(event))
      const pan = drag.current
      if (pan && size.width && size.height) onTransform({
        ...pan.origin,
        x: pan.origin.x + (event.clientX - pan.x) / size.width,
        y: pan.origin.y + (event.clientY - pan.y) / size.height,
      })
    }}
    onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
    {photo.hasThumbnail || photo.hasPreview ? <div ref={image} className="absolute select-none" style={{
      width: width || '100%', height: height || '100%',
      left: `${50 + 100 * transform.x}%`, top: `${50 + 100 * transform.y}%`,
      transform: 'translate(-50%, -50%)',
    }}>
      {/* eslint-disable-next-line @next/next/no-img-element -- private, pre-rendered WebP image. */}
      {photo.hasThumbnail && <img src={photoContentUrl(token, photo.id, 'thumb')} alt={inertLayer || photo.hasPreview ? '' : photo.name} draggable={false}
        onLoad={event => { if (!photo.width || !photo.height) setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight }) }}
        className="absolute inset-0 h-full w-full object-contain" />}
      {/* eslint-disable-next-line @next/next/no-img-element -- private, pre-rendered WebP image. */}
      {photo.hasPreview && <img src={photoContentUrl(token, photo.id, 'preview')} alt={inertLayer ? '' : photo.name} draggable={false}
        onLoad={event => {
          setPreviewReady(true)
          if (!photo.width || !photo.height) setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })
        }}
        className={`absolute inset-0 h-full w-full object-contain transition-opacity duration-150 motion-reduce:transition-none ${previewReady ? 'opacity-100' : 'opacity-0'}`} />}
      {width > 0 && height > 0 && shapes.length > 0 && <svg aria-hidden="true" width={width} height={height} className="pointer-events-none absolute inset-0">
        {shapes.map(shape => renderAnnotationShape(shape, width, height, shape.id))}
      </svg>}
    </div> : <div className="grid h-full place-content-center justify-items-center gap-2 p-4 text-center text-sm text-white/75">
      <ImageOff className="h-5 w-5" />{photo.status === 'ERROR' ? t('unavailable') : t('processing')}
    </div>}
  </div>
}
