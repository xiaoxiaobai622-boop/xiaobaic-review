'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { ChevronRight, Square, SquareCheck } from 'lucide-react'
import { useTranslations } from 'next-intl'
import OverlayMenu from '@/components/OverlayMenu'
import { SharedHover } from '@/components/ui/SharedHover'
import motion from '@/components/ui/surface-motion.module.css'
import { usePresence } from '@/hooks/usePresence'
import { useSubmenuClamp } from '@/hooks/useSubmenuClamp'
import { cn } from '@/lib/utils'
import type { ContextMenuPoint } from '@/lib/context-menu'

export function WorkspaceMenuItem({ className, children, icon, danger = false, ...props }: ComponentProps<'button'> & {
  icon?: ReactNode
  danger?: boolean
}) {
  return <button type="button" role="menuitem" data-hover-item="" className={cn(
    'flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm transition-colors focus-visible:bg-accent disabled:cursor-not-allowed disabled:opacity-40 [&>svg]:h-4 [&>svg]:w-4 [&>svg]:shrink-0',
    danger ? 'text-destructive hover:bg-destructive/10' : 'hover:bg-transparent',
    className,
  )} {...props}>{icon}{children}</button>
}

export function WorkspaceMenuDivider() {
  return <div role="separator" className="my-1 border-t border-border" />
}

export function WorkspaceMenuSelection({ selected, onClick }: {
  selected: boolean
  onClick: NonNullable<ComponentProps<'button'>['onClick']>
}) {
  const t = useTranslations('common')
  return <WorkspaceMenuItem data-media-menu-select onClick={onClick} icon={selected ? <SquareCheck aria-hidden /> : <Square aria-hidden />}>
    {selected ? t('deselect') : t('select')}
  </WorkspaceMenuItem>
}

export function useWorkspaceMenuBranches() {
  const [active, setActive] = useState<string | null>(null)
  const timer = useRef<number | null>(null)
  const keepOpen = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
  }, [])
  const open = useCallback((name: string) => {
    keepOpen()
    setActive(name)
  }, [keepOpen])
  const close = useCallback(() => {
    keepOpen()
    setActive(null)
  }, [keepOpen])
  const closeSoon = () => {
    keepOpen()
    timer.current = window.setTimeout(close, 180)
  }
  useEffect(() => keepOpen, [keepOpen])
  return { active, open, close, closeSoon, keepOpen }
}

type Branches = ReturnType<typeof useWorkspaceMenuBranches>

export function WorkspaceMediaMenu({ open, onClose, anchor, point, focusTarget, label, branches, children }: {
  open: boolean
  onClose: () => void
  anchor?: HTMLElement | null
  point?: ContextMenuPoint | null
  focusTarget?: HTMLElement | null
  label: string
  branches: Branches
  children: (side: 'left' | 'right') => ReactNode
}) {
  const anchorRef = useMemo(() => anchor ? { current: anchor } : undefined, [anchor])
  const menu = useRef<HTMLDivElement>(null)
  function dismissBranch() {
    const id = branches.active
    if (!id) return false
    branches.close()
    menu.current?.querySelector<HTMLElement>(`[data-submenu-trigger="${id}"]`)?.focus({ preventScroll: true })
    return true
  }
  function moveFocus(event: React.KeyboardEvent<HTMLDivElement>) {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (event.key === 'ArrowRight' && focused?.hasAttribute('data-submenu-trigger')) {
      event.preventDefault()
      focused.click()
      return
    }
    if (event.key === 'ArrowLeft' && focused?.closest('[data-submenu-panel]')) {
      event.preventDefault()
      dismissBranch()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const scope = focused?.closest('[role="menu"]') ?? event.currentTarget
    const rows = [...scope.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])')]
      .filter(node => node.closest('[role="menu"]') === scope && node.getAttribute('aria-disabled') !== 'true')
    if (!rows.length) return
    event.preventDefault()
    const index = focused ? rows.indexOf(focused) : -1
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
      : event.key === 'ArrowUp' ? (index <= 0 ? rows.length - 1 : index - 1) : (index + 1) % rows.length
    rows[next]?.focus()
  }
  return <OverlayMenu open={open} onOpenChange={next => { if (!next) { branches.close(); onClose() } }}
    triggerRef={anchorRef} anchorPoint={point} cursorOrigin={point ? focusTarget : undefined}
    returnFocusElement={focusTarget} menuRef={menu}
    placement={{ side: 'bottom', align: point ? 'start' : 'end', gap: 6, padding: 8, pointer: Boolean(point), submenuWidth: 176 }}
    width={208} label={label} onKeyDown={moveFocus} onEscape={dismissBranch}
    onClick={event => event.stopPropagation()} keepSubmenuOverflow={Boolean(branches.active)}
    className="w-52 rounded-[8px] shadow-none">
    {side => <SharedHover radius={4} graceMs={80}>{children(side)}</SharedHover>}
  </OverlayMenu>
}

export function WorkspaceMenuBranch({ id, label, icon, side, branches, children, wide }: {
  id: string
  label: string
  icon: ReactNode
  side: 'left' | 'right'
  branches: Branches
  children: ReactNode
  wide?: boolean
}) {
  const open = branches.active === id
  const presence = usePresence(open, 125)
  const panel = useRef<HTMLDivElement>(null)
  useSubmenuClamp(panel, open, side)
  return <div className="relative"
    onPointerEnter={event => { if (event.pointerType === 'mouse') branches.open(id) }}
    onPointerLeave={event => { if (event.pointerType === 'mouse') branches.closeSoon() }}>
    <WorkspaceMenuItem icon={icon} aria-haspopup="menu" aria-expanded={open} data-submenu-trigger={id} onClick={event => {
      event.stopPropagation()
      branches.open(id)
      requestAnimationFrame(() => requestAnimationFrame(() => {
        panel.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus({ preventScroll: true })
      }))
    }}>
      <span className="min-w-0 flex-1">{label}</span>
      <ChevronRight className="text-muted-foreground" aria-hidden />
    </WorkspaceMenuItem>
    {presence.mounted && <div ref={panel} role="menu" aria-label={label} data-submenu-panel={id} data-submenu-state={presence.state}
      data-submenu-side={side === 'left' ? 'left' : undefined} aria-hidden={!open || undefined} inert={!open}
      onPointerEnter={branches.keepOpen}
      className={cn(motion.submenu, 'absolute top-0 z-[100] max-h-[calc(100dvh-16px)] overflow-auto rounded-[8px] border border-border bg-popover p-1 text-popover-foreground shadow-md',
        wide ? 'w-44' : 'w-40',
        side === 'left' ? 'right-full mr-[8.25px]' : 'left-full ml-[8.25px]')}>
      <SharedHover radius={4} graceMs={80}>{children}</SharedHover>
    </div>}
  </div>
}
