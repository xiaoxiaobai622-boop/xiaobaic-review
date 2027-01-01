'use client'

import OverlayMenu from '@/components/OverlayMenu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import {
  ChevronDown, ChevronRight, Folder, FolderOpen, FolderPlus, Home,
  MoreHorizontal, MoveRight, PanelLeftClose, Pencil, Trash2, X, Check, Lock, LockOpen,
} from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { SharedHover } from '@/components/ui/SharedHover'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  MAX_FOLDER_DEPTH, PROJECT_DND_MIME, collectDescendantIds, folderDepth, folderPath,
  parseProjectDragPayload, sortFoldersDepthFirst, subtreeDepth, wouldCreateCycle,
  type FolderNode,
} from '@/lib/project-folders'
import { NO_GROUP_KEY } from '@/lib/projects-filter'
import { isEditableContextTarget, contextMenuPoint as contextMenuPointFromEvent, elementContextPoint, type ContextMenuPoint } from '@/lib/context-menu'

const COLLAPSED_STORAGE_KEY = 'admin_projects_folder_collapsed'
const ROOT_KEY = ''
const MENU_WIDTH = 160

function loadCollapsed(): Set<string> {
  if (typeof window === 'undefined') return new Set()
  try {
    const raw = localStorage.getItem(COLLAPSED_STORAGE_KEY)
    return new Set(raw ? (JSON.parse(raw) as string[]) : [])
  } catch {
    return new Set()
  }
}

type Editor =
  | { mode: 'create'; parentId: string | null }
  | { mode: 'rename'; id: string }

interface ProjectsFolderTreeProps {
  folders: FolderNode[]
  /** Direct contents per folder id, plus NO_GROUP_KEY for 未归类. */
  counts: Map<string, number>
  total: number
  /** null = 全部项目, NO_GROUP_KEY = 未归类, anything else = that folder. */
  openFolderId: string | null
  isAdmin: boolean
  onOpen: (folderId: string | null) => void
  onCreate: (name: string, parentId: string | null) => Promise<void>
  onRename: (id: string, name: string) => Promise<void>
  onMoveFolder: (id: string, parentId: string | null) => Promise<void>
  onDeleteFolder: (id: string) => Promise<void>
  onSetRestricted?: (id: string, restricted: boolean) => Promise<void> | void
  onDropProjects: (projectIds: string[], folderId: string | null) => Promise<void>
  /**
   * Bumped by the collapsed icon rail's 新建文件夹 button: the inline editor lives here,
   * so the rail asks for it instead of shipping a second create path.
   */
  createRequestKey?: number
  /** Provided only by the wide sidebar: renders the collapse key in the section header. */
  onCollapseRail?: () => void
}

export default function ProjectsFolderTree({
  folders, counts, total, openFolderId, isAdmin,
  onOpen, onCreate, onRename, onMoveFolder, onDeleteFolder, onSetRestricted, onDropProjects,
  createRequestKey, onCollapseRail,
}: ProjectsFolderTreeProps) {
  const t = useTranslations('projects')
  const tc = useTranslations('common')

  const [collapsed, setCollapsed] = useState<Set<string>>(loadCollapsed)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [draft, setDraft] = useState('')
  const [editorError, setEditorError] = useState('')
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState<{ id: string; point: ContextMenuPoint | null } | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const menuTriggerRef = useRef<HTMLElement | null>(null)
  const menuReturnRef = useRef<HTMLElement | null>(null)
  const menuCloseTimer = useRef<number | null>(null)

  const cancelMenuClose = () => {
    if (menuCloseTimer.current) {
      window.clearTimeout(menuCloseTimer.current)
      menuCloseTimer.current = null
    }
  }

  const closeMenu = (restoreFocus = true) => {
    setMenuOpen(false)
    if (restoreFocus) menuReturnRef.current?.focus()
    // Keep the measured position until the exit animation finishes. Opening the
    // next menu (e.g. right-clicking another folder) cancels this pending clear.
    cancelMenuClose()
    menuCloseTimer.current = window.setTimeout(() => {
      menuCloseTimer.current = null
      setMenu(null)
    }, 160)
  }

  useEffect(() => () => cancelMenuClose(), [])

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return

    event.preventDefault()
    const menuEl = menuRef.current
    if (!menuEl) return
    const items = [...menuEl.querySelectorAll<HTMLElement>('[role="menuitem"], button')]
      .filter((el) => !el.hasAttribute('disabled'))
    if (items.length === 0) return

    const current = items.indexOf(document.activeElement as HTMLElement)
    let next = 0
    if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length
    else if (event.key === 'ArrowUp') next = current <= 0 ? items.length - 1 : current - 1
    else if (event.key === 'End') next = items.length - 1
    items[next]?.focus()
  }
  const [moveFolder, setMoveFolder] = useState<FolderNode | null>(null)
  const [moveParent, setMoveParent] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<FolderNode | null>(null)
  const [dropKey, setDropKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const editorRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify([...collapsed]))
  }, [collapsed])

  // The open folder's branch has to stay visible. Collapse state survives reloads, so
  // without this a deep link can leave the tree with no row for the folder you are in.
  useEffect(() => {
    if (!openFolderId || openFolderId === NO_GROUP_KEY) return
    const branch = folderPath(folders, openFolderId).map((f) => f.id)
    if (!branch.length) return
    setCollapsed((prev) => {
      const kept = [...prev].filter((id) => !branch.includes(id))
      return kept.length === prev.size ? prev : new Set(kept)
    })
  }, [openFolderId, folders])

  useEffect(() => {
    if (editor) editorRef.current?.focus()
  }, [editor])

  // The collapsed rail asks for the create editor by bumping the key; the first render
  // must not open it, so the key is compared against what this mount already saw.
  const seenCreateRequest = useRef(createRequestKey ?? 0)
  useEffect(() => {
    if (createRequestKey === undefined || createRequestKey === seenCreateRequest.current) return
    seenCreateRequest.current = createRequestKey
    setEditor({ mode: 'create', parentId: null })
    setDraft('')
    setEditorError('')
  }, [createRequestKey])

  // The sidebar scrolls, so an absolutely-positioned popover would be clipped by
  // it: the menu is portalled to <body> and anchored to the viewport instead.
  const toggleMenu = (folderId: string, trigger: HTMLElement) => {
    menuTriggerRef.current = trigger
    menuReturnRef.current = trigger
    if (menuOpen && menu?.id === folderId) { closeMenu(); return }
    cancelMenuClose()
    setMenu({ id: folderId, point: null })
    setMenuOpen(true)
  }

  const openFolderContextMenu = (
    folder: FolderNode,
    event: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>,
    row: HTMLElement | null,
  ) => {
    if (!isAdmin || !row) return
    if (isEditableContextTarget(event.target)) return
    event.preventDefault()
    event.stopPropagation()
    const focused = document.activeElement instanceof HTMLElement && row.contains(document.activeElement)
      ? document.activeElement
      : null
    const anchor = focused ?? row
    const point = 'clientX' in event
      ? contextMenuPointFromEvent(event, anchor)
      : elementContextPoint(anchor)
    if (!point) return
    cancelMenuClose()
    menuTriggerRef.current = null
    menuReturnRef.current = anchor
    setMenu({ id: folder.id, point })
    setMenuOpen(true)
  }

  const childrenByParent = useMemo(() => {
    const map = new Map<string, FolderNode[]>()
    for (const folder of folders) {
      const key = folder.parentId || ROOT_KEY
      const siblings = map.get(key)
      if (siblings) siblings.push(folder)
      else map.set(key, [folder])
    }
    for (const siblings of map.values()) {
      siblings.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    }
    return map
  }, [folders])

  const orderedFolders = useMemo(() => sortFoldersDepthFirst(folders), [folders])

  // Rows follow the tree with collapsed branches left out, and the inline editor
  // takes the spot where the new or renamed folder will appear.
  const rows = useMemo(() => {
    const out: ({ kind: 'folder'; folder: FolderNode; depth: number } | { kind: 'editor'; parentId: string | null; depth: number })[] = []
    if (editor?.mode === 'create' && !editor.parentId) out.push({ kind: 'editor', parentId: null, depth: 0 })
    const walk = (parentId: string | null, depth: number) => {
      for (const folder of childrenByParent.get(parentId || ROOT_KEY) || []) {
        if (editor?.mode === 'rename' && editor.id === folder.id) {
          out.push({ kind: 'editor', parentId, depth })
        } else {
          out.push({ kind: 'folder', folder, depth })
        }
        if (editor?.mode === 'create' && (editor.parentId || null) === folder.id) {
          out.push({ kind: 'editor', parentId: folder.id, depth: depth + 1 })
        }
        if (!collapsed.has(folder.id)) walk(folder.id, depth + 1)
      }
    }
    walk(null, 0)
    return out
  }, [childrenByParent, collapsed, editor])

  // A new child is one level below its parent, so the parent has to have room left.
  const canNestInto = (folder: FolderNode) => folderDepth(orderedFolders, folder.id) < MAX_FOLDER_DEPTH

  const deleteScope = deleteTarget
    ? (() => {
      const doomed = [deleteTarget.id, ...collectDescendantIds(folders, deleteTarget.id)]
      return {
        subfolders: doomed.length - 1,
        projects: doomed.reduce((n, id) => n + (counts.get(id) ?? 0), 0),
      }
    })()
    : null

  // Where a folder may be moved to: never into itself or under itself, and never
  // deeper than the cap once its own subtree comes along for the ride.
  const moveOptions = useMemo(() => {
    if (!moveFolder) return []
    const carried = subtreeDepth(folders, [moveFolder.id])
    return orderedFolders
      .filter(f => !wouldCreateCycle(folders, moveFolder.id, f.id))
      .filter(f => folderDepth(orderedFolders, f.id) + carried <= MAX_FOLDER_DEPTH)
  }, [moveFolder, folders, orderedFolders])

  const closeEditor = () => {
    setEditor(null)
    setDraft('')
    setEditorError('')
  }

  const submitEditor = async () => {
    const name = draft.trim()
    if (!name) {
      setEditorError(t('folderNameRequired'))
      return
    }
    setBusy(true)
    setEditorError('')
    try {
      if (editor?.mode === 'create') await onCreate(name, editor.parentId)
      else if (editor?.mode === 'rename') await onRename(editor.id, name)
      closeEditor()
    } catch (err) {
      // Stay in the editor: the server's reason ("已有同名文件夹") is what makes
      // the name fixable without guessing.
      setEditorError(err instanceof Error ? err.message : t('operationFailed'))
    } finally {
      setBusy(false)
    }
  }

  function renderEditor(parentId: string | null, depth: number) {
    const isRename = editor?.mode === 'rename'
    return (
      <li key={isRename ? `rename-${editor.id}` : `create-${parentId || ROOT_KEY}`} className="py-0.5">
        <form
          className="flex items-center gap-1"
          style={{ marginLeft: indentOf(depth) }}
          onSubmit={(e) => { e.preventDefault(); void submitEditor() }}
        >
          <Folder className="w-4 h-4 text-muted-foreground flex-shrink-0" aria-hidden />
          <Input
            ref={editorRef}
            value={draft}
            maxLength={60}
            placeholder={t('folderNamePlaceholder')}
            aria-label={isRename ? t('folderRename') : t('folderNew')}
            onChange={(e) => { setDraft(e.target.value); setEditorError('') }}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); closeEditor() } }}
            className="h-8 text-sm px-2"
          />
          <button type="submit" disabled={busy} aria-label={tc('save')} className="text-muted-foreground hover:text-foreground disabled:opacity-40">
            <Check className="w-4 h-4" />
          </button>
          <button type="button" onClick={closeEditor} aria-label={tc('cancel')} className="text-muted-foreground hover:text-foreground">
            <X className="w-4 h-4" />
          </button>
        </form>
        {editorError && <p className="text-xs text-destructive mt-0.5" style={{ marginLeft: indentOf(depth) + 20 }}>{editorError}</p>}
      </li>
    )
  }

  // Hovering a collapsed folder with a drag opens it after a beat, the way a desktop
  // file manager does, so a subfolder buried in a closed branch is reachable in one
  // gesture instead of needing a second trip.
  const [hoverToExpand, setHoverToExpand] = useState<string | null>(null)

  useEffect(() => {
    if (!hoverToExpand) return
    const folderId = hoverToExpand
    const timer = window.setTimeout(() => {
      setCollapsed((prev) => {
        if (!prev.has(folderId)) return prev
        const next = new Set(prev)
        next.delete(folderId)
        return next
      })
      setHoverToExpand(null)
    }, 650)
    return () => window.clearTimeout(timer)
  }, [hoverToExpand])

  // Escape can end a native drag without a final dragleave on the folder.
  useEffect(() => {
    if (!isAdmin) return
    const resetDrop = () => {
      setHoverToExpand(null)
      setDropKey(null)
    }
    window.addEventListener('dragend', resetDrop, true)
    window.addEventListener('blur', resetDrop)
    return () => {
      window.removeEventListener('dragend', resetDrop, true)
      window.removeEventListener('blur', resetDrop)
    }
  }, [isAdmin])

  // Include each row's padding in the drop target. A quick release can follow
  // dragenter before the browser sends another dragover.
  const dropHandlers = (key: string, folderId: string | null) => {
    const highlight = (e: React.DragEvent) => {
      if (!isAdmin || !e.dataTransfer.types.includes(PROJECT_DND_MIME)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      if (dropKey === key) return
      const closedBranch = folderId && collapsed.has(folderId) && (childrenByParent.get(folderId)?.length ?? 0) > 0
      setHoverToExpand(closedBranch ? folderId : null)
      setDropKey(key)
    }
    return {
      onDragEnter: highlight,
      onDragOver: highlight,
      onDragLeave: (e: React.DragEvent) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
        setHoverToExpand(prev => prev === folderId ? null : prev)
        setDropKey(prev => prev === key ? null : prev)
      },
      onDrop: (e: React.DragEvent) => {
        if (!isAdmin || !e.dataTransfer.types.includes(PROJECT_DND_MIME)) return
        e.preventDefault()
        setHoverToExpand(null)
        setDropKey(null)
        const ids = parseProjectDragPayload(e.dataTransfer.getData(PROJECT_DND_MIME))
        if (!ids.length) return
        setActionError('')
        setBusy(true)
        void onDropProjects(ids, folderId)
          .catch((err) => setActionError(err instanceof Error ? err.message : t('operationFailed')))
          .finally(() => setBusy(false))
      },
    }
  }

  const folderById = new Map(folders.map((folder) => [folder.id, folder]))
  const restrictedByAncestor = (folderId: string): boolean => {
    let parentId = folderById.get(folderId)?.parentId ?? null
    while (parentId) {
      const parent = folderById.get(parentId)
      if (parent?.restricted) return true
      parentId = parent?.parentId ?? null
    }
    return false
  }

  const rowClass = (active: boolean, isDropTarget: boolean, contextActive = false) => [
    'group/row w-full flex items-center gap-1 pr-1.5 h-9 rounded-lg text-sm transition-colors',
    'border-2 text-foreground',
    isDropTarget ? 'bg-primary/15 border-primary font-semibold duration-75'
      : active || contextActive ? 'bg-primary-visible border-primary-visible font-semibold' : 'border-transparent',
  ].join(' ')

  return (
    <nav data-project-folders="" aria-label={t('folder')} className="min-w-0">
      <SharedHover className="flex items-center gap-1.5 px-1 pb-1.5" radius={6} graceMs={80}>
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('folder')}</span>
        {isAdmin && (
          <button
            type="button"
            data-hover-item
            onClick={() => { setEditor({ mode: 'create', parentId: null }); setDraft(''); setEditorError('') }}
            aria-label={t('folderNew')}
            title={t('folderNew')}
            className="ml-auto w-7 h-7 rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring inline-flex items-center justify-center"
          >
            <FolderPlus className="w-4 h-4" />
          </button>
        )}
        {/* 收缩键跟着标题行走：它和「新建」同一行、同一尺寸，侧栏顶部不会出现第二行悬空按钮。 */}
        {onCollapseRail && (
          <button
            type="button"
            data-hover-item
            onClick={onCollapseRail}
            aria-label={t('folderRailCollapse')}
            title={t('folderRailCollapse')}
            className={`${isAdmin ? '' : 'ml-auto'} w-7 h-7 rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring inline-flex items-center justify-center`}
          >
            <PanelLeftClose className="w-4 h-4" />
          </button>
        )}
      </SharedHover>

      <SharedHover radius={8} graceMs={90}>
        <ul>
          <li className="pb-0.5">
            <button
              type="button"
              data-hover-item
              data-hover-active={openFolderId === null ? 'true' : undefined}
              onClick={() => onOpen(null)}
              data-folder-row=""
              className={rowClass(openFolderId === null, false)}
            >
              <Home className="w-4 h-4 flex-shrink-0 ml-1.5" aria-hidden />
              <span className="flex-1 min-w-0 truncate text-left">{t('statAll')}</span>
              <CountBadge value={total} onActive={openFolderId === null} />
            </button>
          </li>

          {rows.length === 0 && (
            <li className="px-2 py-2 text-[13px] text-muted-foreground">{t('folderNoFolders')}</li>
          )}

          {rows.map((row) => {
            if (row.kind === 'editor') return renderEditor(row.parentId, row.depth)
            const { folder, depth } = row
            const kids = childrenByParent.get(folder.id) || []
            const isCollapsed = collapsed.has(folder.id)
            const count = counts.get(folder.id) ?? 0
            const active = openFolderId === folder.id
            const contextActive = menu?.id === folder.id && menu.point !== null
            return (
              <li key={folder.id} className="py-[0.1875rem]" data-project-destination={folder.name} {...dropHandlers(folder.id, folder.id)}>
                <div
                  data-folder-row=""
                  className={rowClass(active, dropKey === folder.id, contextActive)}
                  data-hover-item
                  data-hover-active={(active || contextActive || dropKey === folder.id) ? 'true' : undefined}
                  data-card-context
                  data-context-active={contextActive || undefined}
                  style={{ paddingLeft: indentOf(depth) }}
                  onContextMenu={isAdmin ? (event) => openFolderContextMenu(folder, event, event.currentTarget) : undefined}
                  onKeyDown={isAdmin ? (event) => {
                    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
                    openFolderContextMenu(folder, event, event.currentTarget)
                  } : undefined}
                >
                  {kids.length > 0 ? (
                    <button
                      type="button"
                      aria-label={isCollapsed ? t('folderExpand') : t('folderCollapse')}
                      aria-expanded={!isCollapsed}
                      onClick={() => {
                        setCollapsed((prev) => {
                          const next = new Set(prev)
                          if (next.has(folder.id)) next.delete(folder.id)
                          else next.add(folder.id)
                          return next
                        })
                      }}
                      className="w-4 h-4 flex items-center justify-center text-muted-foreground hover:text-foreground flex-shrink-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {isCollapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>
                  ) : (
                    <span className="w-4 flex-shrink-0" aria-hidden />
                  )}
                  <button type="button" onClick={() => onOpen(folder.id)} className="flex-1 min-w-0 flex items-center gap-1.5 text-left h-full rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    {active || dropKey === folder.id ? <FolderOpen className="w-4 h-4 flex-shrink-0" aria-hidden /> : <Folder className="w-4 h-4 flex-shrink-0" aria-hidden />}
                    <span className="truncate">{folder.name}</span>
                    {(folder.restricted || restrictedByAncestor(folder.id)) && (
                      <span className="flex-shrink-0 text-warning" title={t('folderRestricted')} aria-label={t('folderRestricted')}>
                        <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                      </span>
                    )}
                    <CountBadge value={count} className="ml-auto" onActive={active} />
                  </button>
                  {isAdmin && (
                    <div className="flex-shrink-0">
                      <button
                        type="button"
                        aria-label={t('folderActions')}
                        aria-haspopup="menu"
                        aria-expanded={menu?.id === folder.id}
                        onClick={(e) => toggleMenu(folder.id, e.currentTarget)}
                        className="w-6 h-6 rounded text-muted-foreground hover:bg-foreground/[0.08] dark:hover:bg-foreground/[0.14] hover:text-foreground inline-flex items-center justify-center opacity-0 focus:opacity-100 group-hover/row:opacity-100 transition-opacity [@media(pointer:coarse)]:opacity-100"
                      >
                        <MoreHorizontal className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
              </li>
            )
          })}

          <li className="py-[0.1875rem]" data-project-destination={t('folderUnfiled')} {...dropHandlers(NO_GROUP_KEY, null)}>
            <div
              data-folder-row=""
              className={rowClass(openFolderId === NO_GROUP_KEY, dropKey === NO_GROUP_KEY)}
              data-hover-item
              data-hover-active={openFolderId === NO_GROUP_KEY || dropKey === NO_GROUP_KEY ? 'true' : undefined}
              style={{ paddingLeft: indentOf(0) }}
            >
              <span className="w-4 flex-shrink-0" aria-hidden />
              <button type="button" onClick={() => onOpen(NO_GROUP_KEY)} className="flex-1 min-w-0 flex items-center gap-1.5 text-left h-full rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {dropKey === NO_GROUP_KEY
                  ? <FolderOpen className="w-4 h-4 flex-shrink-0" aria-hidden />
                  : <Folder className="w-4 h-4 flex-shrink-0 text-muted-foreground" aria-hidden />}
                <span className="truncate">{t('folderUnfiled')}</span>
                <CountBadge value={counts.get(NO_GROUP_KEY) ?? 0} className="ml-auto" onActive={openFolderId === NO_GROUP_KEY} />
              </button>
              {isAdmin && <div className="w-6 flex-shrink-0" aria-hidden />}
            </div>
          </li>
        </ul>
      </SharedHover>

      {menu && (() => {
        const folder = folders.find((item) => item.id === menu.id)
        if (!folder) return null
        return (
          <OverlayMenu
            open={menuOpen}
            onOpenChange={(open) => { if (!open) closeMenu(false) }}
            label={`${folder.name} ${t('folderActions')}`}
            width={MENU_WIDTH}
            placement={{ align: 'end', side: 'bottom', gap: 6, pointer: menu.point !== null }}
            anchorPoint={menu.point}
            triggerRef={menu.point ? undefined : menuTriggerRef}
            returnFocusRef={menuReturnRef}
            menuRef={menuRef}
            onKeyDown={handleMenuKeyDown}
          >
            <SharedHover radius={6} graceMs={80}>
              <MenuButton
                label={t('folderNewSub')}
                icon={FolderPlus}
                disabled={!canNestInto(folder)}
                hint={canNestInto(folder) ? undefined : t('folderTooDeep')}
                onClick={() => { closeMenu(false); setEditor({ mode: 'create', parentId: folder.id }); setDraft(''); setEditorError('') }}
              />
              <MenuButton
                label={t('folderRename')}
                icon={Pencil}
                onClick={() => { closeMenu(false); setEditor({ mode: 'rename', id: folder.id }); setDraft(folder.name); setEditorError('') }}
              />
              <MenuButton
                label={t('folderMoveFolder')}
                icon={MoveRight}
                onClick={() => { closeMenu(false); setMoveFolder(folder); setMoveParent(folder.parentId || null) }}
              />
              {onSetRestricted && !restrictedByAncestor(folder.id) && (
                <MenuButton
                  label={folder.restricted ? t('folderUnsetRestricted') : t('folderSetRestricted')}
                  icon={folder.restricted ? LockOpen : Lock}
                  onClick={() => {
                    closeMenu(false)
                    void Promise.resolve(onSetRestricted(folder.id, !folder.restricted)).catch((err) => {
                      setActionError(err instanceof Error ? err.message : t('operationFailed'))
                    })
                  }}
                />
              )}
              <div className="mt-1 pt-1 border-t border-border">
                <MenuButton
                  label={t('folderDelete')}
                  icon={Trash2}
                  danger
                  onClick={() => { closeMenu(false); setDeleteTarget(folder) }}
                />
              </div>
            </SharedHover>
          </OverlayMenu>
        )
      })()}

      {actionError && <p className="mt-2 px-1 text-xs text-destructive break-words">{actionError}</p>}

      {/* Move a folder elsewhere in the tree */}
      <Dialog open={!!moveFolder} onOpenChange={(open) => !open && setMoveFolder(null)}>
        <DialogContent className="sm:max-w-sm p-4 sm:p-5">
          <DialogHeader>
            <DialogTitle>{t('folderMoveFolderTitle', { name: moveFolder?.name || '' })}</DialogTitle>
            <DialogDescription>{t('folderMoveFolderHint')}</DialogDescription>
          </DialogHeader>
          <div data-dialog-options="" className="max-h-[45vh] overflow-y-auto -mx-1">
            <button type="button" onClick={() => setMoveParent(null)} className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-[13px] hover:bg-muted text-left">
              <Check className={`w-3.5 h-3.5 flex-shrink-0 ${moveParent === null ? 'text-primary' : 'opacity-0'}`} aria-hidden />
              <Home className="w-3.5 h-3.5 flex-shrink-0" aria-hidden />
              {t('folderTopLevel')}
            </button>
            {moveOptions.map((folder) => {
              const depth = folderDepth(orderedFolders, folder.id) - 1
              return (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => setMoveParent(folder.id)}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-[13px] hover:bg-muted text-left"
                  style={{ paddingLeft: 8 + depth * 14 }}
                >
                  <Check className={`w-3.5 h-3.5 flex-shrink-0 ${moveParent === folder.id ? 'text-primary' : 'opacity-0'}`} aria-hidden />
                  <Folder className="w-3.5 h-3.5 flex-shrink-0" aria-hidden />
                  <span className="truncate">{folder.name}</span>
                </button>
              )
            })}
          </div>
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={() => setMoveFolder(null)}>{tc('cancel')}</Button>
            <Button
              disabled={busy || moveParent === (moveFolder?.parentId || null)}
              onClick={async () => {
                if (!moveFolder) return
                setBusy(true)
                try {
                  await onMoveFolder(moveFolder.id, moveParent)
                  setMoveFolder(null)
                } catch (err) {
                  setActionError(err instanceof Error ? err.message : t('operationFailed'))
                  setMoveFolder(null)
                } finally {
                  setBusy(false)
                }
              }}
            >
              {t('folderMoveFolder')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete: subfolders go with it, projects stay and fall back to 未归类 */}
      <Dialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent className="sm:max-w-sm p-4 sm:p-5">
          <DialogHeader>
            <DialogTitle>{t('folderDeleteTitle')}</DialogTitle>
            <DialogDescription>
              {deleteScope && deleteScope.subfolders > 0
                ? t('folderDeleteBodyNested', { name: deleteTarget?.name || '', subfolders: deleteScope.subfolders, count: deleteScope.projects })
                : t('folderDeleteBody', { name: deleteTarget?.name || '', count: deleteScope?.projects ?? 0 })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={() => setDeleteTarget(null)}>{tc('cancel')}</Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                if (!deleteTarget) return
                setBusy(true)
                // Collapse state lives in localStorage, so the ids going out of
                // existence with this folder have to be dropped from it here — nothing
                // else will ever look them up again.
                const doomed = new Set([deleteTarget.id, ...collectDescendantIds(folders, deleteTarget.id)])
                setCollapsed((prev) => {
                  const kept = [...prev].filter((id) => !doomed.has(id))
                  return kept.length === prev.size ? prev : new Set(kept)
                })
                try {
                  await onDeleteFolder(deleteTarget.id)
                  setDeleteTarget(null)
                } catch (err) {
                  setActionError(err instanceof Error ? err.message : t('operationFailed'))
                  setDeleteTarget(null)
                } finally {
                  setBusy(false)
                }
              }}
            >
              {tc('delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </nav>
  )
}

/** Folders nest 14px per level; the chevron column is inside that offset. */
function indentOf(depth: number): number {
  return 6 + depth * 16
}

function CountBadge({ value, className, onActive }: { value: number; className?: string; onActive?: boolean }) {
  return (
    <span className={`text-xs tabular-nums ${onActive ? 'text-foreground' : value === 0 ? 'text-muted-foreground/50' : 'text-muted-foreground'} ${className || ''}`}>
      {value}
    </span>
  )
}

function MenuButton({
  label, icon: Icon, onClick, disabled, danger, hint,
}: {
  label: string
  icon: typeof Folder
  onClick: () => void
  disabled?: boolean
  danger?: boolean
  hint?: string
}) {
  return (
    <button
      type="button"
      role="menuitem"
      data-hover-item
      onClick={onClick}
      disabled={disabled}
      title={disabled ? hint : undefined}
      className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-sm text-left disabled:opacity-40 ${danger ? 'text-destructive' : ''}`}
    >
      <Icon className="w-4 h-4 flex-shrink-0" />
      {label}
    </button>
  )
}
