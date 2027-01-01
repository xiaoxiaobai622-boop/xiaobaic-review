'use client'

import { useEffect, useRef, useState } from 'react'
import { Minus, Plus, RotateCcw } from 'lucide-react'
import { useRetainedValue } from '@/hooks/usePresence'
import { AVATAR_HEX, getUserColor } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

const size = 512
const initial = { zoom: 100, x: 0, y: 0 }
const minZoom = 25
const maxZoom = 300
const tool = 'size-[48px] shrink-0 rounded-full p-0'

type Props = {
  name: string
  image: HTMLImageElement | null
  saving: boolean
  error?: string
  onClose: () => void
  onRestoreFocus: () => void
  onSave: (canvas: HTMLCanvasElement) => void
}

export default function TeamAvatarCropDialog(props: Props) {
  const { open, value } = useRetainedValue(props.image)
  return (
    <Dialog open={open} onOpenChange={next => { if (!next && !props.saving) props.onClose() }}>
      <DialogContent
        className="max-w-[420px] gap-4"
        hideClose={props.saving}
        onCloseAutoFocus={event => {
          event.preventDefault()
          props.onRestoreFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle>调整团队头像</DialogTitle>
          <DialogDescription>拖动图片定位，用滑杆缩放。</DialogDescription>
        </DialogHeader>
        {value && <CropControls {...props} key={value.src} image={value} />}
      </DialogContent>
    </Dialog>
  )
}

function CropControls({ name, image, saving, error, onClose, onSave }: Props & { image: HTMLImageElement }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  const [crop, setCrop] = useState(initial)
  const { zoom, x, y } = crop
  const scale = zoom / 100 / Math.max(image.naturalWidth, image.naturalHeight)
  const width = image.naturalWidth * scale
  const height = image.naturalHeight * scale

  // Draw the actual square sent to the avatar endpoint. The circular guide is CSS only.
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, size, size)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, (0.5 + x - width / 2) * size, (0.5 + y - height / 2) * size, width * size, height * size)
  }, [image, width, height, x, y])

  function move(dx: number, dy: number) {
    setCrop(prev => {
      // Drag to any corner when enlarged, but keep a small logo within reach.
      const limit = Math.max(0.45, (prev.zoom - 100) / 200)
      const clamp = (offset: number) => Math.max(-limit, Math.min(limit, offset))
      return { ...prev, x: clamp(prev.x + dx), y: clamp(prev.y + dy) }
    })
  }

  function resize(value: number) {
    const next = Math.min(maxZoom, Math.max(minZoom, value))
    setCrop(prev => {
      // Scale the offset down too so zooming out never leaves the image off canvas.
      const ratio = Math.min(1, next / prev.zoom)
      return { zoom: next, x: prev.x * ratio, y: prev.y * ratio }
    })
  }

  return (
    <>
      <div className="flex justify-center rounded-xl bg-muted/60 py-4">
        <div className="relative w-[min(240px,100%,38dvh)] rounded-xl">
          <canvas
            ref={canvas}
            width={size}
            height={size}
            aria-label="头像位置，拖动图片或按方向键移动"
            tabIndex={saving ? -1 : 0}
            className="block aspect-square w-full touch-none select-none rounded-xl cursor-grab active:cursor-grabbing focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
            style={{ backgroundColor: AVATAR_HEX[getUserColor(name, true).border] || '#4f46e5' }}
            onPointerDown={event => {
              if (saving || !event.isPrimary || event.button !== 0) return
              event.currentTarget.setPointerCapture(event.pointerId)
              drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
            }}
            onPointerMove={event => {
              const start = drag.current
              if (!start || saving || start.id !== event.pointerId) return
              const side = event.currentTarget.getBoundingClientRect().width
              move((event.clientX - start.x) / side, (event.clientY - start.y) / side)
              start.x = event.clientX
              start.y = event.clientY
            }}
            onLostPointerCapture={() => { drag.current = null }}
            onKeyDown={event => {
              if (saving) return
              const step = (event.shiftKey ? 16 : 4) / size
              switch (event.key) {
                case 'ArrowLeft': move(-step, 0); break
                case 'ArrowRight': move(step, 0); break
                case 'ArrowUp': move(0, -step); break
                case 'ArrowDown': move(0, step); break
                default: return
              }
              event.preventDefault()
            }}
          />
          <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden rounded-xl">
            <div className="size-full rounded-full border-2 border-white/90 shadow-[0_0_0_240px_rgb(0_0_0/0.52)]" />
          </div>
        </div>
      </div>
      <div>
        <div className="flex items-center justify-between text-sm">
          <label htmlFor="team-avatar-zoom" className="font-medium">缩放</label>
          <span className="tabular-nums text-muted-foreground">{zoom}%</span>
        </div>
        <div className="-mx-2 flex items-center gap-1">
          <Button type="button" variant="ghost" className={tool} aria-label="缩小" disabled={saving || zoom === minZoom} onClick={() => resize(zoom - 10)}>
            <Minus />
          </Button>
          <input
            id="team-avatar-zoom"
            type="range"
            min={minZoom}
            max={maxZoom}
            value={zoom}
            aria-valuetext={zoom + '%'}
            disabled={saving}
            onChange={event => resize(event.currentTarget.valueAsNumber)}
            className="h-[48px] min-w-0 flex-1 cursor-pointer rounded-md accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <Button type="button" variant="ghost" className={tool} aria-label="放大" disabled={saving || zoom === maxZoom} onClick={() => resize(zoom + 10)}>
            <Plus />
          </Button>
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <DialogFooter>
        <Button type="button" variant="ghost" aria-label="重置" className="mr-auto !min-w-[48px] !px-2" disabled={saving} onClick={() => setCrop(initial)}>
          <RotateCcw /><span className="hidden sm:inline">重置</span>
        </Button>
        <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>取消</Button>
        <Button type="button" disabled={saving} onClick={() => canvas.current && onSave(canvas.current)}>
          {saving ? '保存中…' : '保存头像'}
        </Button>
      </DialogFooter>
    </>
  )
}
