'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import Link from 'next/link'
import { ArrowLeft, Calendar, FileText, Save, Share2, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CollapsibleSection } from '@/components/ui/collapsible-section'
import { ProjectOverlay } from '@/components/ProjectOverlay'
import { SharedHover } from '@/components/ui/SharedHover'
import { ReprocessModal } from '@/components/ReprocessModal'
import { RecipientManager } from '@/components/RecipientManager'
import { ScheduleSelector } from '@/components/ScheduleSelector'
import { CompanyNameInput } from '@/components/CompanyNameInput'
import { apiFetch, apiPatch, apiPost } from '@/lib/api-client'
import { logError } from '@/lib/logging'
import { cn } from '@/lib/utils'
import { useSmoothLoading } from '@/hooks/useSmoothLoading'

interface Project {
  id: string
  title: string
  slug: string
  description: string | null
  companyName: string | null
  clientCompanyId: string | null
  enableRevisions: boolean
  maxRevisions: number
  restrictCommentsToLatestVersion: boolean
  hideFeedback: boolean
  restricted: boolean
  canAdminister: boolean
  allowAssetDownload: boolean
  allowPhotoDownload: boolean
  allowReverseShare: boolean
  clientCanApprove: boolean
  showClientTutorial: boolean
  clientNotificationSchedule: string
  clientNotificationTime: string | null
  clientNotificationDay: number | null
  dueDate: string | null
  dueReminder: string | null
}

export type ProjectSettingsSection = 'project-details' | 'client-info' | 'client-share'

interface ProjectSettingsPanelProps {
  projectId: string
  /** page＝/settings 那条路由；overlay＝项目页里浮起来的那一层。两种外壳共用下面这一份内容。 */
  variant: 'page' | 'overlay'
  initialSection?: ProjectSettingsSection
  open?: boolean
  onClose?: () => void
  onSaved?: () => void
}

export function ProjectSettingsPanel({ projectId, variant, initialSection = 'project-details', open = true, onClose, onSaved }: ProjectSettingsPanelProps) {
  const router = useRouter()
  const t = useTranslations('projects')
  const tc = useTranslations('common')

  const [project, setProject] = useState<Project | null>(null)
  const [loading, setLoading] = useState(true)
  const showSkeleton = useSmoothLoading(loading)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [companyName, setCompanyName] = useState('')
  const [clientCompanyId, setClientCompanyId] = useState<string | null>(null)
  const [enableRevisions, setEnableRevisions] = useState(false)
  const [maxRevisions, setMaxRevisions] = useState<number | ''>('')
  const [restrictCommentsToLatestVersion, setRestrictCommentsToLatestVersion] = useState(false)
  const [hideFeedback, setHideFeedback] = useState(false)
  const [restricted, setRestricted] = useState(false)
  const [allowReverseShare, setAllowReverseShare] = useState(false)
  const [clientCanApprove, setClientCanApprove] = useState(true)

  const [clientNotificationSchedule, setClientNotificationSchedule] = useState('HOURLY')
  const [clientNotificationTime, setClientNotificationTime] = useState('09:00')
  const [clientNotificationDay, setClientNotificationDay] = useState(1)

  const [dueDate, setDueDate] = useState('')
  const [dueReminder, setDueReminder] = useState<'NONE' | 'DAY_BEFORE' | 'WEEK_BEFORE'>('NONE')

  const [showProjectDetails, setShowProjectDetails] = useState(false)
  const [showClientInfo, setShowClientInfo] = useState(false)
  const [showClientSharePage, setShowClientSharePage] = useState(false)

  const [activeSection, setActiveSection] = useState<ProjectSettingsSection>(initialSection)

  const [originalTitle, setOriginalTitle] = useState('')

  const [showReprocessModal, setShowReprocessModal] = useState(false)
  const [pendingUpdates, setPendingUpdates] = useState<any>(null)
  const [reprocessing, setReprocessing] = useState(false)

  useEffect(() => {
    async function loadProject() {
      try {
        const response = await apiFetch(`/api/projects/${projectId}`)
        if (!response.ok) {
          throw new Error(t('failedToLoad'))
        }
        const data = await response.json()
        setProject(data)

        setTitle(data.title)
        setDescription(data.description || '')
        setCompanyName(data.companyName || '')
        setClientCompanyId(data.clientCompanyId || null)
        setEnableRevisions(data.enableRevisions)
        setMaxRevisions(data.maxRevisions)
        const nextHideFeedback = Boolean(data.hideFeedback)
        setHideFeedback(nextHideFeedback)
        setRestrictCommentsToLatestVersion(nextHideFeedback ? false : Boolean(data.restrictCommentsToLatestVersion))
        setRestricted(Boolean(data.restricted))
        setAllowReverseShare(data.allowReverseShare ?? false)
        setClientCanApprove(data.clientCanApprove ?? true)

        setOriginalTitle(data.title)

        if (data.dueDate) {
          const d = new Date(data.dueDate)
          setDueDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)
        }
        setDueReminder(data.dueReminder || 'NONE')

        setClientNotificationSchedule(data.clientNotificationSchedule || 'HOURLY')
        setClientNotificationTime(data.clientNotificationTime || '09:00')
        setClientNotificationDay(data.clientNotificationDay ?? 1)
      } catch (err) {
        setError(t('failedToLoadSettings'))
      } finally {
        setLoading(false)
      }
    }

    loadProject()
  }, [projectId, t])

  // PATCH /api/projects/[id] requires project-admin rights; a plain team member
  // could open this page and press 保存 into a bare 403.
  const canSave = project?.canAdminister !== false

  async function handleSave() {
    if (!canSave) return
    setSaving(true)
    setError('')
    setSuccess(false)

    try {
      const finalMaxRevisions = typeof maxRevisions === 'number' ? maxRevisions : parseInt(String(maxRevisions), 10) || 1

      if (enableRevisions && finalMaxRevisions < 1) {
        setError(t('maxRevisionsMinError'))
        setSaving(false)
        return
      }

      const updates: any = {
        title,
        description: description || null,
        companyName: companyName || null,
        clientCompanyId: clientCompanyId || null,
        enableRevisions,
        maxRevisions: enableRevisions ? finalMaxRevisions : 0,
        restrictCommentsToLatestVersion: hideFeedback ? false : restrictCommentsToLatestVersion,
        hideFeedback,
        restricted,
        allowReverseShare,
        clientCanApprove,
        showClientTutorial: false,
        clientNotificationSchedule,
        clientNotificationTime: (clientNotificationSchedule === 'DAILY' || clientNotificationSchedule === 'WEEKLY') ? clientNotificationTime : null,
        clientNotificationDay: clientNotificationSchedule === 'WEEKLY' ? clientNotificationDay : null,
        dueDate: dueDate ? `${dueDate}T12:00:00.000Z` : null,
        dueReminder: dueDate ? dueReminder : null,
      }

      const titleChanged = title !== originalTitle

      if (titleChanged) {
        setPendingUpdates(updates)
        setShowReprocessModal(true)
        setSaving(false)
        return
      }

      await saveSettings(updates)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToSave'))
      setSaving(false)
    }
  }

  async function saveSettings(updates: any, shouldReprocess = false) {
    setSaving(true)
    setError('')

    try {
      await apiPatch(`/api/projects/${projectId}`, updates)

      if (shouldReprocess) {
        await reprocessVideos()
      }

      setSuccess(true)
      setTimeout(() => setSuccess(false), 3000)

      const refreshResponse = await apiFetch(`/api/projects/${projectId}`)
      if (refreshResponse.ok) {
        const refreshedData = await refreshResponse.json()
        setProject(refreshedData)

        setOriginalTitle(refreshedData.title)
      }

      router.refresh()
      onSaved?.()

      setShowReprocessModal(false)
      setPendingUpdates(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToSave'))
    } finally {
      setSaving(false)
    }
  }

  async function reprocessVideos() {
    setReprocessing(true)
    try {
      await apiPost(`/api/projects/${projectId}/reprocess`, { confirm: true })
    } catch (err) {
      logError('Error reprocessing videos:', err)
      // Don't throw - we still want to save settings
    } finally {
      setReprocessing(false)
    }
  }

  const settingSections: { id: ProjectSettingsSection; label: string; icon: typeof FileText }[] = [
    { id: 'project-details', label: t('projectDetails'), icon: FileText },
    { id: 'client-info', label: t('clientInfoNotifications'), icon: Users },
    { id: 'client-share', label: t('clientSharePage'), icon: Share2 },
  ]

  const projectDetailsContent = (
    <>
      <div className="space-y-3 border p-4 rounded-lg bg-muted/30">
        <div className="space-y-2">
          <Label htmlFor="title">{t('titleLabel')}</Label>
          <Input
            id="title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t('titlePlaceholderShort')}
          />
          <p className="text-xs text-muted-foreground">
            {t('titleHint')}
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="description">{t('descriptionLabel')}</Label>
          <Textarea
            id="description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t('descriptionPlaceholderShort')}
            rows={3}
          />
          <p className="text-xs text-muted-foreground">
            {t('descriptionHint')}
          </p>
        </div>
      </div>

      <div className="space-y-3 border p-4 rounded-lg bg-muted/30">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-0.5 flex-1">
            <Label htmlFor="enableRevisions">{t('enableRevisionTracking')}</Label>
            <p className="text-xs text-muted-foreground">
              {t('enableRevisionTrackingDescription')}
            </p>
          </div>
          <Switch
            id="enableRevisions"
            checked={enableRevisions}
            onCheckedChange={setEnableRevisions}
          />
        </div>

        {enableRevisions && (
          <div className="space-y-2">
            <Label htmlFor="maxRevisions">{t('maxRevisions')}</Label>
            <Input
              id="maxRevisions"
              type="number"
              min="1"
              max="20"
              value={maxRevisions}
              onChange={(e) => {
                const val = e.target.value
                if (val === '') {
                  setMaxRevisions('')
                } else {
                  const num = parseInt(val, 10)
                  if (!isNaN(num)) setMaxRevisions(num)
                }
              }}
              onBlur={(e) => {
                const val = e.target.value
                if (val === '') {
                  setMaxRevisions(1)
                } else {
                  const num = parseInt(val, 10)
                  if (isNaN(num) || num < 1) setMaxRevisions(1)
                  else if (num > 20) setMaxRevisions(20)
                }
              }}
            />
            <p className="text-xs text-muted-foreground">
              {t('maxRevisionsHint')}
            </p>
          </div>
        )}
      </div>

      <div className="space-y-3 border p-4 rounded-lg bg-muted/30">
        <Label htmlFor="dueDate" className="flex items-center gap-2">
          <Calendar className="w-4 h-4" />
          {t('dueDateLabel')}
        </Label>
        <div className="space-y-3">
          <Input
            id="dueDate"
            type="date"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t('dueDateHint')}
          </p>

          {dueDate && (
            <div className="space-y-2 pt-2 border-t border-border">
              <Label htmlFor="dueReminder">{t('reminder')}</Label>
              <Select value={dueReminder} onValueChange={(v) => setDueReminder(v as 'NONE' | 'DAY_BEFORE' | 'WEEK_BEFORE')}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="NONE">{t('noReminder')}</SelectItem>
                  <SelectItem value="DAY_BEFORE">{t('dayBefore')}</SelectItem>
                  <SelectItem value="WEEK_BEFORE">{t('weekBefore')}</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {t('reminderHint')}
              </p>
            </div>
          )}

          {dueDate && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-xs text-muted-foreground"
              onClick={() => { setDueDate(''); setDueReminder('NONE') }}
            >
              {t('clearDueDate')}
            </Button>
          )}
        </div>
      </div>

      <div className="space-y-3 border p-4 rounded-lg bg-muted/30">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-0.5 flex-1">
            <Label htmlFor="restricted">{t('restrictTitle')}</Label>
            <p className="text-xs text-muted-foreground">
              {restricted ? t('restrictOnDescription') : t('restrictOffDescription')}
            </p>
            <p className="text-xs text-muted-foreground">
              {t('restrictedProjectHint')}
            </p>
          </div>
          <Switch
            id="restricted"
            checked={restricted}
            onCheckedChange={setRestricted}
          />
        </div>
      </div>
    </>
  )

  const clientInfoContent = (
    <>
      {/* Company/Brand Selection */}
      <div className="space-y-3 border p-4 rounded-lg bg-muted/30">
        <div className="space-y-2">
          <Label htmlFor="companyName">{t('companyBrandName')}</Label>
          <CompanyNameInput
            value={companyName}
            selectedId={clientCompanyId}
            onChange={(name, id) => {
              setCompanyName(name)
              setClientCompanyId(id)
            }}
          />
          <p className="text-xs text-muted-foreground">
            {t('companyBrandNameHint')}
          </p>
        </div>
      </div>

      {/* Recipients */}
      <div className="space-y-3">
        <RecipientManager
          projectId={projectId}
          companyId={clientCompanyId}
          onError={setError}
        />
      </div>

      <div className="space-y-3 border p-4 rounded-lg bg-muted/30">
        <ScheduleSelector
          schedule={clientNotificationSchedule}
          time={clientNotificationTime}
          day={clientNotificationDay}
          onScheduleChange={setClientNotificationSchedule}
          onTimeChange={setClientNotificationTime}
          onDayChange={setClientNotificationDay}
          label={t('clientNotificationSchedule')}
          description={t('clientNotificationScheduleDescription')}
        />
      </div>
    </>
  )

  const clientShareContent = (
    <>
      {/* ── 审核与收录 ───────────────────────────────────────────── */}
      <div className="space-y-3 border p-4 rounded-lg bg-muted/30">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-0.5 flex-1">
            <Label htmlFor="clientCanApprove">{t('allowClientApproval')}</Label>
            <p className="text-xs text-muted-foreground">
              {t('allowClientApprovalDescription')}
            </p>
          </div>
          <Switch
            id="clientCanApprove"
            checked={clientCanApprove}
            onCheckedChange={setClientCanApprove}
          />
        </div>

        <div className="flex items-center justify-between gap-4 pt-3 border-t border-border">
          <div className="space-y-0.5 flex-1">
            <Label htmlFor="allowReverseShare">{t('allowReverseShare')}</Label>
            <p className="text-xs text-muted-foreground">
              {t('allowReverseShareDescription')}
            </p>
          </div>
          <Switch
            id="allowReverseShare"
            checked={allowReverseShare}
            onCheckedChange={setAllowReverseShare}
          />
        </div>
      </div>

      {/* ── 反馈与讨论（互斥联动） ──────────────────────────────── */}
      <div className="space-y-3 border p-4 rounded-lg bg-muted/30">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-0.5 flex-1">
            <Label htmlFor="hideFeedback">{t('hideFeedbackSection')}</Label>
            <p className="text-xs text-muted-foreground">
              {t('hideFeedbackSectionDescription')}
            </p>
          </div>
          <Switch
            id="hideFeedback"
            checked={hideFeedback}
            onCheckedChange={(checked) => {
              setHideFeedback(checked)
              if (checked) {
                setRestrictCommentsToLatestVersion(false)
              }
            }}
          />
        </div>

        <div className={cn('flex items-center justify-between gap-4 pt-3 border-t border-border transition-opacity', hideFeedback && 'opacity-50')}>
          <div className="space-y-0.5 flex-1">
            <Label htmlFor="restrictComments" className={hideFeedback ? 'cursor-not-allowed' : undefined}>
              {t('restrictCommentsLatest')}
            </Label>
            <p className="text-xs text-muted-foreground">
              {hideFeedback ? t('restrictCommentsDisabledByHideFeedback') : t('restrictCommentsLatestDescription')}
            </p>
          </div>
          <Switch
            id="restrictComments"
            checked={hideFeedback ? false : restrictCommentsToLatestVersion}
            disabled={hideFeedback}
            onCheckedChange={setRestrictCommentsToLatestVersion}
          />
        </div>
      </div>

      {/* ── 单链接权限说明 ───────────────────────────────────────── */}
      <p className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground">
        {t('perLinkPermissionsHint')}
      </p>
    </>
  )

  // Section content blocks (shared between mobile and desktop layouts)
  const sectionsMarkup = (
    <>
      {/* Mobile: stacked collapsible cards */}
      <div className="lg:hidden space-y-4 sm:space-y-6">
        <CollapsibleSection className="border-border" title={t('projectDetails')} description={t('projectDetailsDescription')} open={showProjectDetails} onOpenChange={setShowProjectDetails} contentClassName="space-y-4 border-t pt-4">
          {projectDetailsContent}
        </CollapsibleSection>
        <CollapsibleSection className="border-border" title={t('clientInfoNotifications')} description={t('clientInfoNotificationsDescription')} open={showClientInfo} onOpenChange={setShowClientInfo} contentClassName="space-y-6 border-t pt-4">
          {clientInfoContent}
        </CollapsibleSection>
        <CollapsibleSection className="border-border" title={t('clientSharePage')} description={t('clientSharePageDescription')} open={showClientSharePage} onOpenChange={setShowClientSharePage} contentClassName="space-y-6 border-t pt-4">
          {clientShareContent}
        </CollapsibleSection>
      </div>

      {/* Desktop: sidebar nav + content panel */}
      <div className="hidden lg:flex gap-6">
        <div className="w-56 flex-shrink-0">
          <nav className="sticky top-6">
            <SharedHover className="space-y-1" radius={6} graceMs={90}>
              {settingSections.map((section) => (
                <button
                  key={section.id}
                  type="button"
                  data-hover-item=""
                  data-hover-active={activeSection === section.id ? 'true' : undefined}
                  onClick={() => setActiveSection(section.id)}
                  className={cn(
                    'w-full text-left px-3 py-2.5 rounded-md text-sm flex items-center gap-2.5 transition-colors',
                    activeSection === section.id
                      ? 'bg-accent text-foreground font-medium'
                      : 'text-muted-foreground hover:text-foreground hover:bg-transparent'
                  )}
                >
                  <section.icon className="w-4 h-4 flex-shrink-0" />
                  {section.label}
                </button>
              ))}
            </SharedHover>
          </nav>
        </div>

        <div className="flex-1 min-w-0">
          {activeSection === 'project-details' && (
            <CollapsibleSection className="border-border" title={t('projectDetails')} description={t('projectDetailsDescription')} open={true} onOpenChange={() => {}} collapsible={false} contentClassName="space-y-4 border-t pt-4">
              {projectDetailsContent}
            </CollapsibleSection>
          )}
          {activeSection === 'client-info' && (
            <CollapsibleSection className="border-border" title={t('clientInfoNotifications')} description={t('clientInfoNotificationsDescription')} open={true} onOpenChange={() => {}} collapsible={false} contentClassName="space-y-6 border-t pt-4">
              {clientInfoContent}
            </CollapsibleSection>
          )}
          {activeSection === 'client-share' && (
            <CollapsibleSection className="border-border" title={t('clientSharePage')} description={t('clientSharePageDescription')} open={true} onOpenChange={() => {}} collapsible={false} contentClassName="space-y-6 border-t pt-4">
              {clientShareContent}
            </CollapsibleSection>
          )}
        </div>
      </div>
    </>
  )

  const banners = (
    <>
      {!canSave && (
        <div className="mb-4 sm:mb-6 p-3 sm:p-4 bg-muted border-2 border-border rounded-lg">
          <p className="text-xs sm:text-sm text-muted-foreground">{t('settingsReadOnlyForMembers')}</p>
        </div>
      )}

      {error && (
        <div className="mb-4 sm:mb-6 p-3 sm:p-4 bg-destructive-visible border-2 border-destructive-visible rounded-lg">
          <p className="text-xs sm:text-sm text-destructive font-medium">{error}</p>
        </div>
      )}

      {success && (
        <div className="mb-4 sm:mb-6 p-3 sm:p-4 bg-success-visible border-2 border-success-visible rounded-lg">
          <p className="text-xs sm:text-sm text-success font-medium">{t('settingsSaved')}</p>
        </div>
      )}
    </>
  )

  const reprocessModal = (
    <ReprocessModal
      show={showReprocessModal}
      onCancel={() => {
        setShowReprocessModal(false)
        setPendingUpdates(null)
        setSaving(false)
      }}
      onSaveWithoutReprocess={() => saveSettings(pendingUpdates, false)}
      onSaveAndReprocess={() => saveSettings(pendingUpdates, true)}
      saving={saving}
      reprocessing={reprocessing}
    />
  )

  const saveButton = (
    <Button onClick={handleSave} variant="default" disabled={saving || !canSave} size="lg" className="h-11 w-full sm:w-auto">
      <Save className="w-4 h-4 mr-2" />
      {saving ? tc('saving') : tc('saveChanges')}
    </Button>
  )

  if (showSkeleton) {
    const skeletonSections = (
      <>
        <div className="skeleton-group lg:hidden space-y-4 sm:space-y-6" role="status" aria-busy="true">
          <span className="sr-only">{tc('loading')}</span>
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-lg border border-border bg-card p-4 space-y-3">
              <div className="skeleton h-5 w-32 rounded" />
              <div className="skeleton h-3.5 w-52 rounded" />
            </div>
          ))}
        </div>
        <div className="skeleton-group hidden lg:flex gap-6" role="status" aria-busy="true">
          <span className="sr-only">{tc('loading')}</span>
          <div className="w-56 flex-shrink-0 space-y-1.5">
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton h-10 w-full rounded-md" />
            ))}
          </div>
          <div className="flex-1 min-w-0 rounded-lg border border-border bg-card p-6 space-y-4">
            <div className="space-y-2 border-b border-border pb-4">
              <div className="skeleton h-5 w-36 rounded" />
              <div className="skeleton h-3.5 w-64 rounded" />
            </div>
            <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-4">
              <div className="skeleton h-10 w-full rounded-md" />
              <div className="skeleton h-20 w-full rounded-md" />
              <div className="skeleton h-10 w-2/3 rounded-md" />
            </div>
          </div>
        </div>
      </>
    )

    if (variant === 'overlay') {
      return (
        <ProjectOverlay
          tutorial="project-settings"
          title={t('projectSettings')}
          width={760}
          open={open}
          onClose={onClose}
        >
          <div className="px-3 py-3 sm:px-4 sm:py-4 lg:px-6">{skeletonSections}</div>
        </ProjectOverlay>
      )
    }

    return (
      <div className="flex-1 min-h-0 bg-background">
        <div className="max-w-screen-2xl mx-auto px-3 sm:px-4 lg:px-6 py-3 sm:py-6">
          <div className="mb-4 sm:mb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex items-center gap-3 sm:gap-4">
              <div className="skeleton h-11 w-28 rounded-md" />
              <div className="space-y-2">
                <div className="skeleton h-7 w-40 rounded-md" />
                <div className="skeleton h-4 w-52 rounded" />
              </div>
            </div>
            <div className="skeleton h-11 w-full sm:w-32 rounded-md" />
          </div>
          {skeletonSections}
        </div>
      </div>
    )
  }

  if (!project) {
    return (
      <div className="flex-1 min-h-0 bg-background flex items-center justify-center">
        <p className="text-muted-foreground">{t('projectNotFound')}</p>
      </div>
    )
  }

  if (variant === 'overlay') {
    return (
      <ProjectOverlay
        tutorial="project-settings"
        title={t('projectSettings')}
        subtitle={project.title}
        actions={saveButton}
        width={760}
        open={open}
        onClose={onClose}
      >
        <div className="px-3 py-3 sm:px-4 sm:py-4 lg:px-6">
          {banners}
          {sectionsMarkup}
        </div>
        {reprocessModal}
      </ProjectOverlay>
    )
  }

  return (
    <div className="flex-1 min-h-0 bg-background">
      <div className="max-w-screen-2xl mx-auto px-3 sm:px-4 lg:px-6 py-3 sm:py-6">
        <div className="mb-4 sm:mb-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4">
              <Link href={`/studio/projects/${projectId}`}>
                <Button variant="outline" size="default" className="h-11 justify-start px-3">
                  <ArrowLeft className="w-4 h-4 mr-2" />
                  <span className="hidden sm:inline">{t('backToProject')}</span>
                  <span className="sm:hidden">{tc('back')}</span>
                </Button>
              </Link>
              <div className="min-w-0">
                <h1 className="text-2xl sm:text-3xl font-bold">{t('projectSettings')}</h1>
                <p className="text-sm sm:text-base text-muted-foreground mt-1 truncate">{project.title}</p>
              </div>
            </div>

            {saveButton}
          </div>
        </div>

        {banners}

        {sectionsMarkup}

        {reprocessModal}
      </div>
    </div>
  )
}
