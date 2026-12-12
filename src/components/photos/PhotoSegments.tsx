'use client'

import { SharedHover } from '@/components/ui/SharedHover'
import { useSlidingIndicator } from '@/hooks/useSlidingIndicator'

export default function PhotoSegments({ choices, active, onChange }: {
  choices: string[]
  active: number
  onChange: (index: number) => void
}) {
  const { containerRef, rect } = useSlidingIndicator(active)
  return <div ref={containerRef} className="relative inline-flex rounded-md bg-muted p-0.5">
    {rect && <span aria-hidden="true" className="pointer-events-none absolute inset-y-0.5 left-0 rounded bg-background shadow-sm transition-[transform,width] duration-150 motion-reduce:transition-none" style={{ width: rect.width, transform: `translateX(${rect.left}px)` }} />}
    <SharedHover className="flex items-center" radius={4}>
      {choices.map((label, index) => <button key={label} type="button" data-segment="" data-hover-item="" aria-pressed={active === index} className="relative rounded px-2.5 py-1.5 text-xs font-medium" onClick={() => onChange(index)}>{label}</button>)}
    </SharedHover>
  </div>
}
