'use client'

import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { ChevronLeft, ChevronRight, Download, GitCompareArrows, Maximize, Minus, Package, Pencil, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { usePresence } from '@/hooks/usePresence'
import { SharedHover } from '@/components/ui/SharedHover'
import AnnotationToolbar from '@/components/AnnotationToolbar'
import PhotoComparison from '@/components/photos/PhotoComparison'
import PhotoStage, { FIT_PHOTO, photoZoom, type PhotoTransform } from '@/components/photos/PhotoStage'
import { photoContentUrl, type PhotoRecord } from '@/lib/photo-library-types'
import { DEFAULT_STROKE_WIDTH, type AnnotationColor, type DrawingTool, type Point, type Shape } from '@/types/annotations'

export default function PhotoReviewViewer({ photo, versions, token, draft, highlighted, onDraft, onSelect, onNavigate,
  canDraw, canCompare, canDownload, onAssets, startCompare = false, compareControl }: {
  photo: PhotoRecord
  versions: PhotoRecord[]
  token: string
  draft: Shape[]
  highlighted: Shape[]
  onDraft: (shapes: Shape[]) => void
  onSelect: (id: string) => void
  onNavigate: (direction: number) => void
  canDraw: boolean
  canCompare: boolean
  canDownload: boolean
  onAssets?: () => void
  startCompare?: boolean
  compareControl?: { open: boolean; onChange: (open: boolean) => void }
}) {
  const t = useTranslations('photoReview')
  const [transform, setTransform] = useState<PhotoTransform>(FIT_PHOTO)
  const [localCompare, setLocalCompare] = useState(startCompare)
  const compare = compareControl?.open ?? localCompare
  const setCompare = compareControl?.onChange ?? setLocalCompare
  const [drawing, setDrawing] = useState(false)
  const [tool, setTool] = useState<DrawingTool>('freehand')
  const [color, setColor] = useState<AnnotationColor>('#EF4444')
  const [strokeWidth, setStrokeWidth] = useState(DEFAULT_STROKE_WIDTH)
  const [opacity, setOpacity] = useState(1)
  const active = useRef<Shape | null>(null)
  const [activeShape, setActiveShape] = useState<Shape | null>(null)
  const comparisons = versions.filter(item => item.status === 'READY')
  const showComparison = canCompare && comparisons.length > 1 && compare && highlighted.length === 0
  const toolsVisible = usePresence(drawing && canDraw && !showComparison)
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,button,[contenteditable], [role="dialog"]'))) return
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      onNavigate(event.key === 'ArrowLeft' ? -1 : 1)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onNavigate])

  function updateShape(shape: Shape | null) {
    active.current = shape
    setActiveShape(shape)
  }
  const drawHandlers = drawing && canDraw ? {
    start(point: Point) {
      if (draft.length >= 200) return
      const props = { id: crypto.randomUUID(), color, strokeWidth, opacity }
      updateShape(tool === 'freehand' ? { ...props, type: tool, points: [point] } : { ...props, type: tool, start: point, end: point })
    },
    move(point: Point) {
      const shape = active.current
      if (shape) updateShape(shape.type === 'freehand'
        ? { ...shape, points: [...shape.points.slice(0, 998), point] }
        : { ...shape, end: point })
    },
    end() {
      if (active.current && (active.current.type !== 'freehand' || active.current.points.length > 1)) onDraft([...draft, active.current])
      updateShape(null)
    },
  } : undefined

  return <div className="flex h-full min-h-0 flex-col bg-popover">
    <div className="relative min-h-56 flex-1 lg:min-h-0">
      {showComparison ? <PhotoComparison versions={comparisons} initialRight={comparisons.find(item => item.id === photo.id) ?? comparisons[0]} token={token} transform={transform} onTransform={setTransform} /> :
        <PhotoStage key={photo.id} photo={photo} token={token} transform={transform} onTransform={setTransform}
          shapes={[...highlighted, ...draft, ...(activeShape ? [activeShape] : [])]} drawing={drawHandlers} />}
      {toolsVisible.mounted && <AnnotationToolbar open={toolsVisible.state === 'open'} activeTool={tool} activeColor={color} strokeWidth={strokeWidth} opacity={opacity}
        onColorChange={setColor} onToolChange={setTool} onStrokeWidthChange={setStrokeWidth} onOpacityChange={setOpacity}
        canUndo={draft.length > 0} onUndo={() => onDraft(draft.slice(0, -1))}
        onCancel={() => { setDrawing(false); onDraft([]) }} placement="photo" />}
    </div>
    <SharedHover className="flex flex-wrap items-center gap-1 border-t border-border px-2 py-1.5" radius={6}>
      {!compareControl && <>
        <Button size="icon" variant="ghost" data-hover-item="" className="h-8 w-8 hover:bg-transparent" onClick={() => onNavigate(-1)} aria-label={t('previous')} title={t('previous')}><ChevronLeft className="h-4 w-4" /></Button>
        <select aria-label={t('version')} value={photo.id} onChange={event => onSelect(event.target.value)} className="h-8 rounded border border-input bg-background px-2 text-xs">
          {versions.map(version => <option value={version.id} key={version.id}>{version.versionLabel}{version.status === 'ROLLED_BACK' ? ` · ${t('rolledBack')}` : ''}</option>)}
        </select>
        <Button size="icon" variant="ghost" data-hover-item="" className="h-8 w-8 hover:bg-transparent" onClick={() => onNavigate(1)} aria-label={t('next')} title={t('next')}><ChevronRight className="h-4 w-4" /></Button>
        {canCompare && comparisons.length > 1 && <Button size="icon" variant={showComparison ? 'secondary' : 'ghost'} data-hover-item="" className="h-8 w-8 hover:bg-transparent" aria-pressed={showComparison} aria-label={t('compare')} title={t('compare')} onClick={() => { setCompare(!compare); setDrawing(false) }}><GitCompareArrows className="h-4 w-4" /></Button>}
      </>}
      {canDraw && <Button size="icon" variant={drawing ? 'secondary' : 'ghost'} data-hover-item="" className="h-8 w-8 hover:bg-transparent" aria-pressed={drawing && !showComparison} aria-label={t('annotate')} title={t('annotate')} onClick={() => { setDrawing(showComparison || !drawing); setCompare(false) }}><Pencil className="h-4 w-4" /></Button>}
      <Button size="icon" variant="ghost" data-hover-item="" className="h-8 w-8 hover:bg-transparent" onClick={() => setTransform(FIT_PHOTO)} aria-label={t('fit')} title={t('fit')}><Maximize className="h-4 w-4" /></Button>
      <Button size="sm" variant="ghost" data-hover-item="" className="h-8 px-2 text-xs hover:bg-transparent" onClick={() => setTransform({ ...FIT_PHOTO, actual: true })} title={t('actualSize')}>100%</Button>
      <Button size="icon" variant="ghost" data-hover-item="" className="h-7 w-7 hover:bg-transparent" onClick={() => setTransform(value => ({ ...value, zoom: photoZoom(value.zoom - 0.25) }))} aria-label={t('zoomOut')} title={t('zoomOut')}><Minus className="h-3.5 w-3.5" /></Button>
      <input className="w-[4.5rem] accent-foreground" type="range" min={25} max={400} step={5} value={Math.round(transform.zoom * 100)} aria-label={t('zoom')}
        onChange={event => setTransform({ ...transform, zoom: photoZoom(Number(event.target.value) / 100) })} />
      <Button size="icon" variant="ghost" data-hover-item="" className="h-7 w-7 hover:bg-transparent" onClick={() => setTransform(value => ({ ...value, zoom: photoZoom(value.zoom + 0.25) }))} aria-label={t('zoomIn')} title={t('zoomIn')}><Plus className="h-3.5 w-3.5" /></Button>
      <output className="text-[11px] tabular-nums text-muted-foreground">{Math.round(transform.zoom * 100)}%</output>
      {onAssets && <Button size="icon" variant="ghost" data-hover-item="" className="h-8 w-8 hover:bg-transparent" onClick={onAssets} aria-label={t('assets')} title={t('assets')}><Package className="h-4 w-4" /></Button>}
      {canDownload && photo.status !== 'UPLOADING' && <Button asChild variant="ghost" size="icon" className="h-8 w-8 hover:bg-transparent">
        <a data-hover-item="" href={photoContentUrl(token, photo.id, 'download')} title={t('downloadOriginal')} aria-label={t('downloadOriginal')}><Download className="h-4 w-4" /></a>
      </Button>}
    </SharedHover>
  </div>
}
