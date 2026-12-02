'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronDown, Loader2, Search } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { apiFetch } from '@/lib/api-client'
import ReviewPopup from '@/components/ReviewPopup'
import { SharedHover } from '@/components/ui/SharedHover'

interface SwitchProject {
  id: string
  title: string
  projectCode?: string | null
}

interface ProjectSwitcherProps {
  currentProjectId: string
  currentTitle: string
  onNavigateRoot?: () => void
  rootDropActive?: boolean
  onRootDragEnter?: (event: DragEvent) => void
  onRootDragOver?: (event: DragEvent) => void
  onRootDragLeave?: (event: DragEvent) => void
  onRootDrop?: (event: DragEvent) => void
}

export default function ProjectSwitcher({
  currentProjectId,
  currentTitle,
  onNavigateRoot,
  rootDropActive = false,
  onRootDragEnter,
  onRootDragOver,
  onRootDragLeave,
  onRootDrop,
}: ProjectSwitcherProps) {
  const t = useTranslations('videoUi')
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [projects, setProjects] = useState<SwitchProject[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const attemptedRef = useRef(false)

  const load = useCallback(async () => {
    attemptedRef.current = true
    setLoading(true)
    setError(false)
    try {
      const response = await apiFetch('/api/projects')
      if (!response.ok) throw new Error('failed')
      const data = await response.json()
      const list = Array.isArray(data.projects) ? data.projects : Array.isArray(data) ? data : []
      setProjects(list.map((project: any) => ({
        id: project.id,
        title: project.title || project.name || project.projectCode || project.id,
        projectCode: project.projectCode,
      })))
    } catch {
      setError(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open || attemptedRef.current) return
    void load()
  }, [open, load])

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOpen(true)
      }
    }
    window.addEventListener('keydown', handleShortcut)
    return () => window.removeEventListener('keydown', handleShortcut)
  }, [])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return projects
    return projects.filter((project) =>
      project.title.toLowerCase().includes(q) ||
      (project.projectCode || '').toLowerCase().includes(q)
    )
  }, [projects, query])

  const choose = (project: SwitchProject) => {
    setOpen(false)
    setQuery('')
    if (project.id !== currentProjectId) router.push(`/studio/projects/${project.id}`)
  }

  return (
    <div className="relative flex min-w-0 items-center">
      {onNavigateRoot ? (
        <>
          <button
            type="button"
            data-hover-item=""
            onClick={onNavigateRoot}
            onDragEnter={onRootDragEnter}
            onDragOver={onRootDragOver}
            onDragLeave={onRootDragLeave}
            onDrop={onRootDrop}
            title={t('rootFolder')}
            className={`max-w-[12rem] truncate rounded px-1 py-0.5 text-sm font-medium outline-none transition-colors hover:text-foreground [&[data-hover-item]]:hover:bg-transparent focus-visible:ring-2 focus-visible:ring-ring ${
              rootDropActive ? 'bg-primary/10 text-foreground ring-2 ring-primary/35' : 'text-muted-foreground'
            }`}
          >
            {currentTitle}
          </button>
          <button
            ref={triggerRef}
            type="button"
            data-hover-item=""
            onClick={() => setOpen((current) => !current)}
            className="inline-flex h-6 w-5 shrink-0 items-center justify-center rounded text-muted-foreground outline-none transition-colors hover:text-foreground [&[data-hover-item]]:hover:bg-transparent focus-visible:ring-2 focus-visible:ring-ring"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-label={t('switchProject')}
            title={t('switchProject')}
          >
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          </button>
        </>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          data-hover-item=""
          onClick={() => setOpen((current) => !current)}
          className="flex min-w-0 items-center gap-1 rounded px-1 py-0.5 text-sm font-semibold text-foreground outline-none hover:bg-foreground/[0.06] [&[data-hover-item]]:hover:bg-transparent focus-visible:ring-2 focus-visible:ring-ring"
          aria-haspopup="dialog"
          aria-expanded={open}
          title={t('switchProject')}
        >
          <span className="max-w-[14rem] truncate">{currentTitle}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </button>
      )}

      <ReviewPopup
        id="project-switcher"
        open={open}
        onOpenChange={setOpen}
        anchor={triggerRef}
        label={t('switchProject')}
        side="bottom"
        align="start"
        width={320}
      >
        <div className="border-b border-border/70 p-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('searchProjects')}
              aria-label={t('searchProjects')}
              className="h-8 w-full rounded-md border border-input bg-background pl-8 pr-10 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <span className="pointer-events-none absolute right-2.5 top-2 text-[10px] text-muted-foreground">⌘K</span>
          </div>
        </div>
        <div className="max-h-72 overflow-y-auto p-1">
          {loading ? (
            <p className="flex items-center gap-2 px-2 py-3 text-[12px] text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />{t('searchProjects')}
            </p>
          ) : error ? (
            <div className="px-2 py-3">
              <p className="text-[12px] text-destructive">{t('loadFailed')}</p>
              <button
                type="button"
                onClick={() => { attemptedRef.current = false; void load() }}
                className="mt-2 text-[12px] text-primary hover:underline"
              >
                {t('retry')}
              </button>
            </div>
          ) : visible.length === 0 ? (
            <p className="px-2 py-3 text-[12px] text-muted-foreground">{t('noMatchingAssets')}</p>
          ) : (
            <SharedHover radius={4} graceMs={80}>
              {visible.map((project) => (
                <button
                  key={project.id}
                  type="button"
                  data-hover-item=""
                  aria-current={project.id === currentProjectId ? 'page' : undefined}
                  onClick={() => choose(project)}
                  className={`flex w-full items-center gap-2 rounded px-2 py-2 text-left text-[12.5px] hover:bg-transparent focus-visible:bg-accent ${
                    project.id === currentProjectId ? 'font-semibold text-foreground' : 'text-foreground'
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate">{project.title}</span>
                  {project.projectCode && (
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{project.projectCode}</span>
                  )}
                </button>
              ))}
            </SharedHover>
          )}
        </div>
      </ReviewPopup>
    </div>
  )
}
