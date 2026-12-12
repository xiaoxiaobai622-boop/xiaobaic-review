'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter, usePathname } from 'next/navigation'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogClose } from '@/components/ui/dialog'
import { Building2, FolderKanban, FolderTree, Plus, AlertCircle, ChevronRight, Lock, PanelLeftOpen, Home, Folder, FolderOpen, FolderPlus } from 'lucide-react'
import { useAuth } from '@/components/AuthProvider'
import ProjectsList from '@/components/ProjectsList'
import ProjectsToolbar from '@/components/projects/ProjectsToolbar'
import ProjectsFilterChips from '@/components/projects/ProjectsFilterChips'
import ProjectsSavedViews, { type SavedView } from '@/components/projects/ProjectsSavedViews'
import ProjectsSearchBar from '@/components/projects/ProjectsSearchBar'
import ProjectsDashboard, { ProjectsStats } from '@/components/projects/ProjectsDashboard'
import ProjectRecycleBin from '@/components/projects/ProjectRecycleBin'
import ProjectsFolderTree from '@/components/projects/ProjectsFolderTree'
import OverlayMenu from '@/components/OverlayMenu'
import TeamAvatarStack from '@/components/projects/TeamAvatarStack'
import TeamInviteButton from '@/components/projects/TeamInviteButton'
import { SharedHover } from '@/components/ui/SharedHover'
import { usePresence } from '@/hooks/usePresence'
import { InitialPending } from '@/components/InitialPending'
import { apiFetch, apiPatch, apiPost, apiDelete } from '@/lib/api-client'
import { logError } from '@/lib/logging'
import { useTranslations } from 'next-intl'
import { Switch } from '@/components/ui/switch'
import type { ViewMode } from '@/components/ViewModeToggle'
import { getActiveTeamId } from '@/lib/team-store'
import { STUDIO_HEADER_SHELL_CLASS } from '@/app/studio/shell'
import { useStudioTitle } from '@/lib/use-studio-title'
import { folderPath, type FolderNode } from '@/lib/project-folders'
import {
  applyProjectsQuery,
  clientLabelFor,
  clientKeyFor,
  countProjectsByGroup,
  deserializeFilterState,
  emptyFilterState,
  filterStateFromParams,
  filterStateToParams,
  getDistinctClients,
  getDistinctYears,
  isFilterActive,
  serializeFilterState,
  scopeProjectsToFolder,
  NO_GROUP_KEY,
  type ProjectListItem,
  type ProjectsFilterState,
  type SerializedFilterState,
} from '@/lib/projects-filter'

const FILTERS_STORAGE_KEY = 'admin_projects_filters'
const VIEW_MODE_STORAGE_KEY = 'admin_projects_view'
const CARD_SIZE_STORAGE_KEY = 'admin_projects_cover_size'
const FOLDER_RAIL_STORAGE_KEY = 'admin_projects_folder_rail_collapsed'

function loadInitialFilters(searchParams: URLSearchParams): ProjectsFilterState {
  // URL params take precedence so shareable URLs work
  const fromUrl = filterStateFromParams(searchParams)
  if (isFilterActive(fromUrl) || searchParams.has('sort')) return fromUrl

  if (typeof window !== 'undefined') {
    const stored = localStorage.getItem(FILTERS_STORAGE_KEY)
    if (stored) {
      try {
        return deserializeFilterState(JSON.parse(stored) as SerializedFilterState)
      } catch {
        // fall through
      }
    }
  }
  return emptyFilterState()
}

function loadInitialViewMode(): ViewMode {
  if (typeof window === 'undefined') return 'grid'
  const stored = localStorage.getItem(VIEW_MODE_STORAGE_KEY)
  if (stored === 'grid' || stored === 'table') return stored
  if (stored === 'list') return 'table'
  return 'grid'
}

function loadInitialCardSize(): 'large' | 'compact' {
  if (typeof window === 'undefined') return 'compact'
  return localStorage.getItem(CARD_SIZE_STORAGE_KEY) === 'large' ? 'large' : 'compact'
}

export default function AdminPage() {
  const t = useTranslations('projects')
  const tc = useTranslations('common')
  useStudioTitle(t('dashboard'))
  const router = useRouter()
  const { user, canAccessProtectedContent } = useAuth()
  const pathname = usePathname()
  const activeTeamId = getActiveTeamId()
  const activeTeam = user?.teams?.find((item) => item.team.id === activeTeamId) || user?.teams?.[0]
  const canInviteMembers = user?.teamRole === 'OWNER' || user?.teamRole === 'ADMIN'
  const [unreadProjectIds, setUnreadProjectIds] = useState<Set<string>>(new Set())
  const hasTeam = (user?.teams?.length ?? 0) > 0
  const teamDisabled = activeTeam?.team.status === 'DISABLED'

  const [projects, setProjects] = useState<ProjectListItem[] | null>(null)
  const [loading, setLoading] = useState(true)
  const showSkeleton = !canAccessProtectedContent || (loading && projects === null)
  const [loadError, setLoadError] = useState('')
  const [filters, setFilters] = useState<ProjectsFilterState>(() =>
    loadInitialFilters(new URLSearchParams(typeof window !== 'undefined' ? window.location.search : ''))
  )
  const [savedViews, setSavedViews] = useState<SavedView[]>([])
  const [folders, setFolders] = useState<FolderNode[]>([])
  const [foldersLoaded, setFoldersLoaded] = useState(false)
  const [openFolderId, setOpenFolderId] = useState<string | null>(() =>
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('folder') : null
  )
  const [folderDrawer, setFolderDrawer] = useState(false)
  // 跨会话记忆：树自己的折叠集合就存在 localStorage 里，侧栏收缩是同一层的偏好，不该刷新就忘。
  const [folderRailCollapsed, setFolderRailCollapsed] = useState(
    () => typeof window !== 'undefined' && localStorage.getItem(FOLDER_RAIL_STORAGE_KEY) === '1'
  )
  const [folderCreateRequest, setFolderCreateRequest] = useState(0)
  const [folderSidebarMenuPoint, setFolderSidebarMenuPoint] = useState<{ x: number; y: number } | null>(null)
  const [folderSidebarMenuOpen, setFolderSidebarMenuOpen] = useState(false)
  const [viewMode, setViewMode] = useState<ViewMode>(loadInitialViewMode)
  const [cardSize, setCardSize] = useState<'large' | 'compact'>(loadInitialCardSize)

  // New Project Modal state
  const [showNewProjectModal, setShowNewProjectModal] = useState(false)
  const [creating, setCreating] = useState(false)
  const [restricted, setRestricted] = useState(false)
  const [projectTitle, setProjectTitle] = useState('')
  const [projectDescription, setProjectDescription] = useState('')
  const [projectDueDate, setProjectDueDate] = useState('')
  const [newProjectClients, setNewProjectClients] = useState<Array<{ id: string; name: string }> | null>(null)
  const [selectedNewProjectClientId, setSelectedNewProjectClientId] = useState<string | null>(null)
  const [showMoreOptions, setShowMoreOptions] = useState(false)
  const moreOptionsPresence = usePresence(showMoreOptions, 210)
  const [formError, setFormError] = useState('')
  // Load saved views from API
  useEffect(() => {
    // 没有团队时这页会跳去建团队，不必先发一轮注定 403 的请求。
    if (!canAccessProtectedContent || !hasTeam) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await apiFetch('/api/studio/saved-views')
        if (!res.ok || cancelled) return
        const data = await res.json()
        setSavedViews(data.views || [])
      } catch {
        // non-fatal: dashboard works without saved views
      }
    })()
    return () => { cancelled = true }
  }, [canAccessProtectedContent, hasTeam])

  // Load project folders from API
  const loadFolders = async () => {
    try {
      const res = await apiFetch('/api/studio/project-groups')
      if (!res.ok) return
      const data = await res.json()
      setFolders(data.groups || [])
      setFoldersLoaded(true)
    } catch {
      // non-fatal: the grid works without folders, they just stay unfiled
    }
  }

  useEffect(() => {
    if (!canAccessProtectedContent || !hasTeam) return
    void loadFolders()
  }, [canAccessProtectedContent, hasTeam])

  // A folder id can outlive its folder (a link opened after it was deleted), and an
  // unknown folder would read as "this folder is empty" with no way back out.
  useEffect(() => {
    if (!foldersLoaded || !openFolderId || openFolderId === NO_GROUP_KEY) return
    if (!folders.some((f) => f.id === openFolderId)) setOpenFolderId(null)
  }, [foldersLoaded, openFolderId, folders])

  // Persist filters to localStorage and sync to URL
  useEffect(() => {
    localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(serializeFilterState(filters)))
    if (!canAccessProtectedContent || pathname !== window.location.pathname) return
    const params = filterStateToParams(filters)
    // Which folder is open is navigation, not a filter, so it never lands in a saved view.
    if (openFolderId) params.set('folder', openFolderId)
    const query = params.toString()
    const nextSearch = query ? `?${query}` : ''
    if (nextSearch !== window.location.search) {
      window.history.replaceState(null, '', `${pathname}${nextSearch}${window.location.hash}`)
    }
  }, [canAccessProtectedContent, filters, openFolderId, pathname])

  useEffect(() => {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, viewMode)
  }, [viewMode])

  useEffect(() => {
    localStorage.setItem(CARD_SIZE_STORAGE_KEY, cardSize)
  }, [cardSize])

  useEffect(() => {
    localStorage.setItem(FOLDER_RAIL_STORAGE_KEY, folderRailCollapsed ? '1' : '0')
  }, [folderRailCollapsed])

  // 窄栏搜索现在进整页了，这条总线留着给别的入口往这页送关键字
  // （只改 filters.q，网格自己的筛选逻辑一行不动，同 commentPosted 的用法）。
  useEffect(() => {
    const handleRailSearch = (event: Event) => {
      const detail = (event as CustomEvent<{ q?: string }>).detail
      if (typeof detail?.q !== 'string') return
      setFilters((prev) => (prev.q === detail.q ? prev : { ...prev, q: detail.q as string }))
    }
    window.addEventListener('railSearchQuery', handleRailSearch as EventListener)
    return () => window.removeEventListener('railSearchQuery', handleRailSearch as EventListener)
  }, [])

  const loadProjects = useCallback(async () => {
    try {
      const projectsRes = await apiFetch('/api/projects')

      if (projectsRes.ok) {
        const data = await projectsRes.json()
        setProjects(data.projects || data || [])
        setLoadError('')
      } else {
        // A failed request must not render as "no projects yet", which reads as
        // if the team's data had disappeared.
        setProjects([])
        if (projectsRes.status === 403) {
          const body = await projectsRes.json().catch(() => null) as { error?: string } | null
          if (body?.error === 'You do not belong to a team') {
            router.replace('/studio/team')
            return
          }
          setLoadError('当前账号没有权限读取项目列表')
        } else {
          setLoadError(`项目列表加载失败（HTTP ${projectsRes.status}）`)
        }
      }
    } catch {
      setProjects([])
      setLoadError('项目列表加载失败，请检查网络后重试')
    } finally {
      setLoading(false)
    }
  }, [router])

  useEffect(() => {
    if (!canAccessProtectedContent) return
    if (!hasTeam) {
      setLoading(false)
      return
    }
    loadProjects()
  }, [activeTeamId, canAccessProtectedContent, hasTeam, loadProjects])

  // Options and badges are derived from everything the caller can see under the
  // current filters, then the grid keeps only the open folder's direct contents — so
  // a folder's badge always equals what clicking it brings up.
  const { clientOptions, yearOptions, visibleProjects, filteredProjects, clientLabels, folderCounts } = useMemo(() => {
    const list = projects || []
    const labels: Record<string, string> = {}
    for (const p of list) {
      const k = clientKeyFor(p)
      const l = clientLabelFor(p)
      if (l) labels[k] = l
    }
    const visible = applyProjectsQuery(list, filters)
    return {
      clientOptions: getDistinctClients(list),
      yearOptions: getDistinctYears(list),
      visibleProjects: visible,
      filteredProjects: scopeProjectsToFolder(visible, openFolderId),
      clientLabels: labels,
      folderCounts: countProjectsByGroup(visible),
    }
  }, [projects, filters, openFolderId])

  const breadcrumbs = useMemo(() => {
    if (!openFolderId) return []
    if (openFolderId === NO_GROUP_KEY) {
      return [{ id: NO_GROUP_KEY, name: t('folderUnfiled'), parentId: null }]
    }
    return folderPath(folders, openFolderId)
  }, [openFolderId, folders, t])

  // Saved view handlers — persist to DB
  const handleSaveView = async (name: string) => {
    try {
      const view = await apiPost('/api/studio/saved-views', {
        name,
        state: serializeFilterState(filters),
      })
      setSavedViews(prev => [...prev, view.view])
    } catch (err) {
      logError('Failed to save view:', err)
    }
  }

  const handleSelectView = (view: SavedView | null) => {
    if (!view) {
      setFilters(emptyFilterState())
      return
    }
    setFilters(deserializeFilterState(view.state))
  }

  const handleDeleteView = async (id: string) => {
    // Optimistic remove; on failure, refetch to restore truth
    setSavedViews(prev => prev.filter(v => v.id !== id))
    try {
      const res = await apiFetch(`/api/studio/saved-views/${id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error('delete failed')
    } catch (err) {
      logError('Failed to delete view:', err)
      try {
        const res = await apiFetch('/api/studio/saved-views')
        if (res.ok) {
          const data = await res.json()
          setSavedViews(data.views || [])
        }
      } catch {
        // give up; user can refresh
      }
    }
  }

  const handleClearAll = () => setFilters(emptyFilterState())

  const openFolder = (folderId: string | null) => {
    setOpenFolderId(folderId)
    setFolderDrawer(false)
  }

  // Folder handlers let errors throw: ProjectsFolderTree keeps the editor open and
  // shows the server's reason inline, which is what makes a duplicate name fixable.
  const handleCreateFolder = async (name: string, parentId: string | null) => {
    await apiPost('/api/studio/project-groups', { name, parentId })
    await loadFolders()
  }

  const handleRenameFolder = async (id: string, name: string) => {
    await apiPatch(`/api/studio/project-groups/${id}`, { name })
    await loadFolders()
  }

  const handleMoveFolder = async (id: string, parentId: string | null) => {
    await apiPatch(`/api/studio/project-groups/${id}`, { parentId })
    await loadFolders()
  }

  const handleSetFolderRestricted = async (id: string, restricted: boolean) => {
    await apiPatch(`/api/studio/project-groups/${id}`, { restricted })
    await loadFolders()
  }

  const handleDeleteFolder = async (id: string) => {
    await apiDelete(`/api/studio/project-groups/${id}`)
    await loadFolders()
    // Whatever was inside the folder (and its subfolders) falls back to "未归类"
    // server-side, so the counts have to be re-read rather than patched locally.
    await loadProjects()
  }

  // One PATCH per project, the way batch status changes already work. Every write is
  // attempted before reporting, and the list is re-read either way, so a half-done
  // move never leaves the sidebar counts lying about where the projects are.
  const handleMoveProjects = async (projectIds: string[], folderId: string | null) => {
    // A project already filed where it is being dropped has nothing to write: sending
    // the PATCH anyway reloads the grid to show the same thing.
    const toMove = projectIds.filter((id) => {
      const current = (projects ?? []).find((p) => p.id === id)
      return !current || (current.groupId || null) !== folderId
    })
    if (!toMove.length) return
    const results = await Promise.allSettled(
      toMove.map((id) => apiPatch(`/api/projects/${id}`, { groupId: folderId }))
    )
    await loadProjects()
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason
    }
  }

  function openNewProjectModal() {
    setProjectTitle('')
    setProjectDescription('')
    setProjectDueDate('')
    setSelectedNewProjectClientId(null)
    setShowMoreOptions(false)
    setRestricted(false)
    setFormError('')
    setShowNewProjectModal(true)

    if (newProjectClients === null) {
      void (async () => {
        try {
          const response = await apiFetch('/api/clients')
          if (!response.ok) throw new Error('Failed to load clients')
          const data = await response.json()
          setNewProjectClients(
            Array.isArray(data.companies)
              ? data.companies.map((company: { id: string; name: string }) => ({ id: company.id, name: company.name }))
              : []
          )
        } catch {
          setNewProjectClients([])
        }
      })()
    }
  }

  async function handleCreateProject() {
    if (!projectTitle.trim()) {
      setFormError(t('titleRequired2'))
      return
    }

    setCreating(true)
    setFormError('')

    try {
      const data: Record<string, unknown> = {
        title: projectTitle,
        authMode: 'NONE',
        restricted,
      }

      if (projectDescription) data.description = projectDescription
      if (projectDueDate) data.dueDate = `${projectDueDate}T12:00:00.000Z`
      const selectedClient = selectedNewProjectClientId
        ? newProjectClients?.find((client) => client.id === selectedNewProjectClientId)
        : null
      if (selectedClient) {
        data.clientCompanyId = selectedClient.id
        data.companyName = selectedClient.name
      }
      // The ghost/create button lives inside the open folder; file the new project
      // there in the same request, not back in 未归类.
      if (openFolderId && openFolderId !== NO_GROUP_KEY) data.groupId = openFolderId

      const project = await apiPost('/api/projects', data)
      setShowNewProjectModal(false)
      router.push(`/studio/projects/${project.id}`)
    } catch (error) {
      if (error instanceof Error) {
        setFormError(error.message || t('failedToCreateProject'))
      } else {
        setFormError(t('failedToCreateProject'))
      }
    } finally {
      setCreating(false)
    }
  }

  function renderNewProjectModal() {
    return (
      <Dialog open={showNewProjectModal} onOpenChange={setShowNewProjectModal}>
        <DialogContent className="sm:max-w-lg max-h-[calc(100dvh-3rem)] sm:max-h-[85vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FolderKanban className="w-5 h-5 text-primary" />
              {t('createNew')}
            </DialogTitle>
            <DialogDescription>
              {t('createDescription')}
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto space-y-4 py-4 -mx-4 px-4 sm:-mx-6 sm:px-6">
            {formError && (
              <div className="p-3 bg-destructive/10 border border-destructive/20 rounded-md flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-destructive flex-shrink-0" />
                <span className="text-sm text-destructive">{formError}</span>
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="projectTitle">{t('titleRequired')}</Label>
              <Input
                id="projectTitle"
                placeholder={t('titlePlaceholder')}
                value={projectTitle}
                onChange={(e) => setProjectTitle(e.target.value)}
                autoComplete="off"
                data-form-type="other"
                data-lpignore="true"
                data-1p-ignore
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="projectDescription">{t('descriptionOptional')}</Label>
              <Textarea
                id="projectDescription"
                placeholder={t('descriptionPlaceholder')}
                value={projectDescription}
                onChange={(e) => setProjectDescription(e.target.value)}
                rows={2}
              />
            </div>

            <div className="space-y-3">
              <button
                type="button"
                onClick={() => setShowMoreOptions((value) => !value)}
                aria-expanded={showMoreOptions}
                aria-controls="new-project-more"
                className="flex items-center gap-1.5 rounded-sm text-sm font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronRight className={`h-4 w-4 transition-transform ${showMoreOptions ? 'rotate-90' : ''}`} />
                {t('moreOptions')}
              </button>

              {moreOptionsPresence.mounted && (
                <div
                  id="new-project-more"
                  aria-hidden={!showMoreOptions || undefined}
                  inert={!showMoreOptions || undefined}
                  className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${showMoreOptions && moreOptionsPresence.state === 'open' ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0 pointer-events-none'}`}
                >
                  <div className="overflow-hidden">
                    <div className="space-y-4 rounded-lg border border-border p-4">
                      <div className="space-y-2">
                        <Label htmlFor="projectDueDate">{t('dueDateOptional')}</Label>
                        <Input
                          id="projectDueDate"
                          type="date"
                          value={projectDueDate}
                          onChange={(event) => setProjectDueDate(event.target.value)}
                          disabled={creating}
                        />
                      </div>

                      <div className="space-y-2">
                        <Label htmlFor="projectClient">{t('clientOptional')}</Label>
                        <Select
                          value={selectedNewProjectClientId ?? 'none'}
                          onValueChange={(value) => setSelectedNewProjectClientId(value === 'none' ? null : value)}
                          disabled={creating}
                        >
                          <SelectTrigger id="projectClient">
                            <SelectValue placeholder={t('selectClient')} />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">{t('noClient')}</SelectItem>
                            {(newProjectClients ?? []).map((client) => (
                              <SelectItem key={client.id} value={client.id}>{client.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* 设为受限：对标 frame.io restricted。开 = 仅受邀成员与团队管理员可见，关 = 团队全员可见。 */}
            <div className="rounded-lg bg-muted/60 p-4">
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  <Lock className="mt-0.5 h-5 w-5 shrink-0" />
                  <div className="space-y-1">
                    <Label htmlFor="restrictedToggle" className="text-sm font-semibold">
                      {t('restrictTitle')}
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      {restricted ? t('restrictOnDescription') : t('restrictOffDescription')}
                    </p>
                  </div>
                </div>
                <Switch
                  id="restrictedToggle"
                  checked={restricted}
                  disabled={creating}
                  onCheckedChange={setRestricted}
                />
              </div>
            </div>

          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={creating}>{tc('cancel')}</Button>
            </DialogClose>
            <Button onClick={handleCreateProject} disabled={creating}>
              <Plus className="w-4 h-4 mr-2" />
              {creating ? tc('creating') : t('createProject')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }


  useEffect(() => {
    const teamId = activeTeam?.team.id
    if (!teamId) {
      setUnreadProjectIds(new Set())
      return
    }
    let cancelled = false
    const loadUnreadProjects = async () => {
      const ids = new Set<string>()
      try {
        const responses = await Promise.all(
          (['TEAM', 'MENTION'] as const).map((category) =>
            apiFetch(`/api/notifications?category=${category}&filter=unread&limit=100`, { cache: 'no-store' }),
          ),
        )
        const feeds = await Promise.all(responses.map((response) => (response.ok ? response.json() : null)))
        for (const feed of feeds) {
          for (const item of (feed?.items || []) as Array<{ projectId?: string | null }>) {
            if (item.projectId) ids.add(item.projectId)
          }
        }
      } catch {
        // The card dots disappear only for this refresh; the next interval retries.
      }
      if (!cancelled) setUnreadProjectIds(ids)
    }
    void loadUnreadProjects()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadUnreadProjects()
    }, 30_000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [activeTeam?.team.id])

  if (showSkeleton) {
    const skeletonGridClass = cardSize === 'compact'
      ? 'grid gap-x-[16px] gap-y-[20px] [grid-template-columns:repeat(auto-fill,minmax(236px,1fr))]'
      : 'grid gap-x-[20px] gap-y-[24px] [grid-template-columns:repeat(auto-fill,minmax(300px,1fr))]'

    return (
      <InitialPending>
        <div className="flex-1 min-h-0 bg-background lg:flex-none lg:h-[calc(100dvh-var(--admin-header-height))] lg:overflow-hidden">
          <div className="w-full px-3 py-3 sm:px-4 lg:flex lg:h-full lg:min-h-0 lg:flex-col lg:pl-0 lg:pr-[2px] lg:pt-0 lg:pb-[2px]" aria-busy="true">
            <p className="sr-only" role="status">{t('loadingProjects')}</p>
            <div className={`flex items-center justify-between gap-4 border-b border-border pb-3 mb-3 ${STUDIO_HEADER_SHELL_CLASS}`}>
              <div className="skeleton h-7 w-32 rounded-md" />
              <div className="flex items-center gap-2">
                <div className="skeleton h-7 w-20 rounded-full" />
                <div className="skeleton h-8 w-20 rounded-[8px]" />
              </div>
            </div>

            <div className="flex items-start gap-4 lg:min-h-0 lg:flex-1 lg:items-stretch lg:gap-[var(--studio-shell-gap)]">
              <aside className={`scrollbar-hidden hidden h-full min-h-0 flex-shrink-0 flex-col gap-1.5 overflow-y-auto px-2 pb-4 lg:flex lg:rounded-[8px] lg:bg-popover ${folderRailCollapsed ? 'w-14 items-center' : 'lg:w-[var(--studio-sidebar-width)]'}`}>
                {[0, 1, 2, 3, 4].map((key) => (
                  <div key={key} className={`skeleton h-8 rounded-[8px] ${folderRailCollapsed ? 'w-9' : 'w-full'}`} />
                ))}
              </aside>

              <div className="scrollbar-hidden min-w-0 flex-1 lg:min-h-0 lg:overflow-y-auto lg:rounded-[8px] lg:bg-popover lg:px-4 lg:py-4">
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <div className="skeleton h-8 w-24 rounded-[8px]" />
                  <div className="skeleton h-8 w-20 rounded-[8px]" />
                  <div className="skeleton h-8 w-20 rounded-[8px]" />
                  <div className="skeleton h-8 w-16 rounded-[8px]" />
                  <div className="skeleton ml-auto h-8 w-56 rounded-[8px]" />
                </div>

                <div className="skeleton-group mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                  {[0, 1, 2, 3].map((key) => (
                    <div key={key} className="flex items-center gap-3 rounded-lg border border-border/50 bg-card p-4 shadow-elevation-md">
                      <div className="skeleton h-9 w-9 flex-shrink-0 rounded-[10px]" />
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="skeleton h-6 w-10 rounded" />
                        <div className="skeleton h-3.5 w-16 rounded" />
                      </div>
                    </div>
                  ))}
                </div>

                {viewMode === 'grid' ? (
                  <>
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <div className="skeleton h-5 w-24 rounded-md" />
                      <div className="flex items-center gap-2">
                        <div className="skeleton h-8 w-36 rounded-[8px]" />
                        <div className="skeleton h-8 w-20 rounded-[8px]" />
                      </div>
                    </div>
                    <div className={skeletonGridClass} data-project-grid={cardSize}>
                      {[0, 1, 2, 3, 4, 5].map((key) => (
                        <div key={key} className="flex flex-col gap-[8px]">
                          <div className="skeleton aspect-video w-full rounded-[14px]" />
                          <div className="flex h-[30px] items-center gap-2 px-0.5">
                            <div className="skeleton h-3.5 w-3/5 rounded" />
                            <div className="skeleton ml-auto h-3 w-12 rounded" />
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="skeleton-group space-y-2.5 rounded-xl border border-border bg-card p-3">
                    {[0, 1, 2, 3, 4, 5].map((key) => (
                      <div key={key} className="skeleton h-10 w-full rounded-md" />
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </InitialPending>
    )
  }

  const totalProjects = projects?.length ?? 0

  if (teamDisabled) {
    return (
      <div className="flex-1 min-h-0 bg-background">
        <div className="w-full px-3 py-3 sm:px-4 lg:pl-0 lg:pr-5">
          <div className="flex justify-between items-center gap-4 mb-4 sm:mb-6">
            <div>
              <h1 className="text-2xl sm:text-3xl font-bold flex min-h-[44px] items-center gap-2">
                <FolderKanban className="w-7 h-7 sm:w-8 sm:h-8" />
                {t('dashboard')}
              </h1>
            </div>
          </div>
          <Card>
            <div className="py-12 text-center">
              <Building2 className="mx-auto h-10 w-10 text-muted-foreground" />
              <p className="mt-3 text-sm font-medium">团队已停用</p>
              <p className="mt-1 text-sm text-muted-foreground">团队数据仍然保留，启用后即可继续使用项目和视频。</p>
              <Button asChild variant="outline" className="mt-4">
                <Link href="/studio/team?tab=team">查看团队信息</Link>
              </Button>
            </div>
          </Card>
        </div>
      </div>
    )
  }

  if (loadError && totalProjects === 0) {
    return (
      <div className="flex-1 min-h-0 bg-background">
        <div className="w-full px-3 py-3 sm:px-4 lg:pl-0 lg:pr-5">
          <div className="mb-4 sm:mb-6">
            <h1 className="text-2xl sm:text-3xl font-bold flex items-center gap-2">
              <FolderKanban className="w-7 h-7 sm:w-8 sm:h-8" />
              {t('dashboard')}
            </h1>
          </div>
          <Card>
            <div className="py-12 text-center" role="alert">
              <p className="text-sm font-medium text-destructive">{loadError}</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {loadError.includes('没有权限')
                  ? '请切换到有权限的团队，或联系团队管理员。'
                  : '项目数据仍在服务器上，恢复连接后重试即可。'}
              </p>
              <Button
                variant="outline"
                className="mt-4"
                onClick={() => {
                  setProjects(null)
                  setLoading(true)
                  void loadProjects()
                }}
              >
                重试
              </Button>
            </div>
          </Card>
        </div>
      </div>
    )
  }

  if (totalProjects === 0 && user?.role === 'ADMIN') {
    return (
      <div className="flex-1 min-h-0 bg-background">
        <div className="w-full px-3 py-3 sm:px-4 lg:pl-0 lg:pr-5">
          <div className="flex justify-between items-center gap-4 mb-4 sm:mb-6">
            <div>
              <h1 className="text-2xl sm:text-3xl font-bold flex min-h-[44px] items-center gap-2">
                <FolderKanban className="w-7 h-7 sm:w-8 sm:h-8" />
                {t('dashboard')}
              </h1>
            </div>
            <div className="flex items-center gap-2">
              {canInviteMembers && activeTeam && <ProjectRecycleBin key={activeTeam.team.id} teamId={activeTeam.team.id} onRestored={() => void loadProjects()} />}
              <TeamAvatarStack teamId={activeTeam?.team.id ?? null} />
              {canInviteMembers && <TeamInviteButton teamId={activeTeam?.team.id ?? null} teamName={activeTeam?.team.name} />}
            </div>
          </div>
          <Card>
            <div className="py-12 text-center">
              <p className="text-muted-foreground mb-4">{t('noProjectsYet')}</p>
              <Button variant="default" size="default" onClick={openNewProjectModal}>
                <Plus className="w-4 h-4 mr-2" />
                {t('createFirst')}
              </Button>
            </div>
          </Card>
        </div>
        {renderNewProjectModal()}
      </div>
    )
  }

  const isAdmin = user?.role === 'ADMIN'

  // Only an untouched, genuinely empty folder gets the drag-here guidance; an empty
  // result from the filters is a different problem and keeps the generic copy.
  const folderEmptyMessage =
    openFolderId && openFolderId !== NO_GROUP_KEY && !isFilterActive(filters)
      ? t('folderEmpty')
      : undefined

  // 收缩列里的「新建文件夹」只能向树要它那个行内编辑器：展开 + 递增请求键。
  const requestFolderCreate = () => {
    setFolderRailCollapsed(false)
    setFolderCreateRequest((key) => key + 1)
  }

  const closeFolderSidebarMenu = () => {
    setFolderSidebarMenuOpen(false)
    window.setTimeout(() => setFolderSidebarMenuPoint(null), 160)
  }

  const renderFolderTree = (withCollapseRail: boolean) => (
    <ProjectsFolderTree
      folders={folders}
      counts={folderCounts}
      total={visibleProjects.length}
      openFolderId={openFolderId}
      isAdmin={isAdmin}
      onOpen={openFolder}
      onCreate={handleCreateFolder}
      onRename={handleRenameFolder}
      onMoveFolder={handleMoveFolder}
      onDeleteFolder={handleDeleteFolder}
      onSetRestricted={handleSetFolderRestricted}
      onDropProjects={handleMoveProjects}
      createRequestKey={folderCreateRequest}
      onCollapseRail={withCollapseRail ? () => setFolderRailCollapsed(true) : undefined}
    />
  )

  const renderFolderBreadcrumb = (inToolbar = false) => (
    <div className={`flex min-w-0 flex-wrap items-center gap-2 ${inToolbar ? '' : 'mb-2'} ${openFolderId ? '' : 'lg:hidden'}`}>
      <Button variant="outline" size="sm" className="lg:hidden px-2.5 text-[12.5px]" onClick={() => setFolderDrawer(true)}>
        <FolderTree className="w-3.5 h-3.5 mr-1" />
        {breadcrumbs[breadcrumbs.length - 1]?.name || t('folder')}
      </Button>

      {openFolderId && (
        // Under lg the drawer button above already says which folder this is,
        // and the tree it opens is the way back up — the full path would just
        // repeat it on a screen two crumbs wide.
        <nav aria-label={t('folder')} className="hidden lg:flex items-center gap-1 text-[13px] min-w-0">
          <button
            type="button"
            onClick={() => openFolder(null)}
            className="text-muted-foreground hover:text-foreground rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('statAll')}
          </button>
          {breadcrumbs.map((folder, i) => (
            <span key={folder.id} className="flex items-center gap-1 min-w-0">
              <ChevronRight className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" aria-hidden />
              {i === breadcrumbs.length - 1 ? (
                <span className="inline-flex items-center gap-1 font-semibold text-foreground">
                  {folder.restricted && <Lock className="h-3.5 w-3.5 shrink-0 text-warning" aria-label={t('folderRestricted')} />}
                  <span className="truncate max-w-[200px]" title={folder.name}>{folder.name}</span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => openFolder(folder.id)}
                  title={folder.name}
                  className="text-muted-foreground hover:text-foreground truncate max-w-[140px] rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {folder.name}
                </button>
              )}
            </span>
          ))}
        </nav>
      )}
    </div>
  )

  const folderTree = renderFolderTree(false)

  return (
    // lg:flex-none 不能省：flex-1 的 flex-basis:0% 会在列向父容器里盖掉下面的 lg:h-[calc(100dvh…)]，
    // 外壳被撑到内容高、overflow-hidden 形同虚设，网格最后一排在矮视口/缩放下滚不到。
    // 固定外壳高度后，滚动交给内容列的 lg:overflow-y-auto，工具栏与侧栏保持不动。
    <div className="flex-1 min-h-0 bg-background lg:flex-none lg:h-[calc(100dvh-var(--admin-header-height))] lg:overflow-hidden">
      <div className="w-full px-3 py-3 sm:px-4 lg:flex lg:h-full lg:min-h-0 lg:flex-col lg:pl-0 lg:pr-[2px] lg:pt-0 lg:pb-[2px]">
        <div className={`flex justify-between items-center gap-4 border-b border-border pb-3 mb-3 ${STUDIO_HEADER_SHELL_CLASS}`}>
          <div>
            <h1 className="text-xl sm:text-2xl font-semibold flex min-h-[44px] items-center gap-2 lg:min-h-0">
              <FolderKanban className="w-6 h-6" />
              {t('dashboard')}
            </h1>
          </div>
          <div className="flex items-center gap-2">
            {canInviteMembers && activeTeam && <ProjectRecycleBin key={activeTeam.team.id} teamId={activeTeam.team.id} onRestored={() => void loadProjects()} />}
            <TeamAvatarStack teamId={activeTeam?.team.id ?? null} />
            {canInviteMembers && <TeamInviteButton teamId={activeTeam?.team.id ?? null} teamName={activeTeam?.team.name} />}
          </div>
        </div>

        <div className="flex items-start gap-4 lg:min-h-0 lg:flex-1 lg:items-stretch lg:gap-[var(--studio-shell-gap)]">
          <aside
            className={`scrollbar-hidden hidden h-full min-h-0 flex-shrink-0 overflow-y-auto px-2 pb-4 lg:block lg:rounded-[8px] lg:bg-popover ${folderRailCollapsed ? 'w-14' : 'lg:w-[var(--studio-sidebar-width)]'}`}
            onContextMenu={isAdmin ? (event) => {
              const target = event.target as HTMLElement
              if (target.closest('[data-card-context], button, a, input, textarea, select, [contenteditable="true"], [role="menu"]')) return
              event.preventDefault()
              setFolderSidebarMenuPoint({ x: event.clientX, y: event.clientY })
              setFolderSidebarMenuOpen(true)
            } : undefined}
          >
            {/* 收缩时树只隐藏、不卸载：行内编辑器与折叠集合都活在组件里，
                卸载再挂就等于给「新建文件夹」写第二套实现。 */}
            <div className={folderRailCollapsed ? 'hidden' : undefined}>{renderFolderTree(true)}</div>
            {folderRailCollapsed && (
              <SharedHover as="nav" aria-label={t('folder')} className="flex flex-col items-center gap-1" radius={8} graceMs={90}>
                {/* 展开键沿用标题行的尺寸与位置，切换时下面的图标列不会整体下沉。 */}
                <div className="flex w-full justify-end px-1 pb-1.5">
                  <FolderRailButton compact label={t('folderRailExpand')} onClick={() => setFolderRailCollapsed(false)}>
                    <PanelLeftOpen className="w-4 h-4" />
                  </FolderRailButton>
                </div>
                <FolderRailButton label={`${t('statAll')} · ${visibleProjects.length}`} active={openFolderId === null} onClick={() => openFolder(null)}>
                  <Home className="w-[18px] h-[18px]" />
                </FolderRailButton>
                {folders.filter((folder) => !folder.parentId).map((folder) => (
                  <FolderRailButton
                    key={folder.id}
                    label={`${folder.name} · ${folderCounts.get(folder.id) ?? 0}`}
                    active={openFolderId === folder.id}
                    onClick={() => openFolder(folder.id)}
                  >
                    {openFolderId === folder.id ? <FolderOpen className="w-[18px] h-[18px]" /> : <Folder className="w-[18px] h-[18px]" />}
                  </FolderRailButton>
                ))}
                <FolderRailButton
                  label={`${t('folderUnfiled')} · ${folderCounts.get(NO_GROUP_KEY) ?? 0}`}
                  active={openFolderId === NO_GROUP_KEY}
                  onClick={() => openFolder(NO_GROUP_KEY)}
                >
                  <Folder className="w-[18px] h-[18px]" />
                </FolderRailButton>
                {/* 新建/重命名/移动/删除只在展开态有位置；收缩列至少要留住建站入口。 */}
                {isAdmin && (
                  <>
                    <span className="my-1 h-px w-7 bg-border" aria-hidden />
                    <FolderRailButton label={t('folderNew')} onClick={requestFolderCreate}>
                      <FolderPlus className="w-[18px] h-[18px]" />
                    </FolderRailButton>
                  </>
                )}
              </SharedHover>
            )}
          </aside>

          <div className="scrollbar-hidden min-w-0 flex-1 lg:min-h-0 lg:overflow-y-auto lg:rounded-[8px] lg:bg-popover lg:px-4 lg:py-4">
            {/* 列表视图没有分组/批量那一行，面包屑仍留在工具栏上方。 */}
            {viewMode !== 'grid' && renderFolderBreadcrumb()}

            {/* One toolbar row: saved views and filters on the left, search docked to the right end. */}
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <SharedHover className="flex min-w-0 flex-wrap items-center gap-2" graceMs={100}>
                <ProjectsSavedViews
                  views={savedViews}
                  filters={filters}
                  onSelect={handleSelectView}
                  onSave={handleSaveView}
                  onDelete={handleDeleteView}
                />

                <ProjectsToolbar
                  filters={filters}
                  onChange={setFilters}
                  clientOptions={clientOptions}
                  yearOptions={yearOptions}
                  viewMode={viewMode}
                  onViewModeChange={setViewMode}
                  cardSize={cardSize}
                  onCardSizeChange={setCardSize}
                />
              </SharedHover>

              <ProjectsSearchBar
                value={filters.q}
                onChange={(q) => setFilters({ ...filters, q })}
              />
            </div>

            <ProjectsFilterChips
              filters={filters}
              onChange={setFilters}
              clientLabels={clientLabels}
              onClearAll={handleClearAll}
            />

            <ProjectsStats projects={filteredProjects} />

            {viewMode === 'grid' ? (
              <ProjectsDashboard
                projects={filteredProjects}
                isAdmin={isAdmin}
                folders={folders}
                showFolderChip={openFolderId === null}
                emptyMessage={folderEmptyMessage}
                folderBreadcrumb={renderFolderBreadcrumb(true)}
                onMoveProjects={handleMoveProjects}
                onMutated={() => void loadProjects()}
                onCreateProject={openNewProjectModal}
                unreadProjectIds={unreadProjectIds}
                cardSize={cardSize}
              />
            ) : (
              <ProjectsList
                projects={filteredProjects}
                viewMode={viewMode}
                folders={folders}
                showFolderColumn={openFolderId === null}
                emptyMessage={folderEmptyMessage}
              />
            )}
          </div>
        </div>
      </div>

      <Dialog open={folderDrawer} onOpenChange={setFolderDrawer}>
        <DialogContent className="lg:hidden max-w-xs p-4">
          <DialogHeader>
            <DialogTitle className="text-[15px]">{t('folder')}</DialogTitle>
          </DialogHeader>
          {folderTree}
        </DialogContent>
      </Dialog>

      {folderSidebarMenuPoint && (
        <OverlayMenu
          open={folderSidebarMenuOpen}
          onOpenChange={(open) => { if (!open) closeFolderSidebarMenu() }}
          label={t('folderNew')}
          width={200}
          anchorPoint={folderSidebarMenuPoint}
          className="rounded-[8px] p-1.5 shadow-xl"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              closeFolderSidebarMenu()
              requestFolderCreate()
            }}
            className="flex w-full items-center gap-2.5 rounded-md px-3 py-2.5 text-left text-sm hover:bg-foreground/[0.06] dark:hover:bg-foreground/[0.12] focus-visible:bg-foreground/[0.06] dark:focus-visible:bg-foreground/[0.12] focus-visible:outline-none"
          >
            <FolderPlus className="h-4 w-4" />
            {t('folderNew')}
          </button>
        </OverlayMenu>
      )}

      {renderNewProjectModal()}
    </div>
  )
}

/** 收缩后的文件夹侧栏只剩图标，tooltip、aria-label 和 focus 环三样都不能省。 */
function FolderRailButton({ label, active, compact, onClick, children }: { label: string; active?: boolean; compact?: boolean; onClick: () => void; children: React.ReactNode }) {
  if (compact) {
    // 标题行那一枚要和树自带的「新建」同尺寸同观感，所以走同一套类。
    return (
      <button
        type="button"
        data-hover-item
        onClick={onClick}
        title={label}
        aria-label={label}
        className="inline-flex w-7 h-7 items-center justify-center rounded-md text-muted-foreground hover:text-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring"
      >
        {children}
      </button>
    )
  }
  return (
    <button
      type="button"
      data-hover-item
      data-hover-active={active ? 'true' : undefined}
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-current={active ? 'true' : undefined}
      className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border-2 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
        active
          ? 'border-primary-visible bg-primary-visible text-foreground'
          : 'border-transparent text-muted-foreground hover:text-foreground'
      }`}
    >
      {children}
    </button>
  )
}
