'use client'

import { appAlert, appConfirm } from '@/components/AppDialogProvider'

import { useState, useEffect, useCallback, useMemo } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { Card } from '@/components/ui/card'
import PlatformCopyValue from '@/components/PlatformCopyValue'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { Shield, AlertTriangle, Info, XCircle, Trash2, RefreshCw, ChevronRight, ChevronDown, Unlock, Tag, ShieldX } from 'lucide-react'
import FilterDropdown from '@/components/FilterDropdown'
import { formatBeijingDateTime } from '@/lib/utils'
import { apiDelete, apiFetch } from '@/lib/api-client'
import { logError } from '@/lib/logging'
import {
  formatSecurityEventType,
  getSecurityEventDescription,
  getSecurityEventCategory,
  formatIpAddress,
  formatSessionId
} from '@/lib/security-events'

interface SecurityEvent {
  id: string
  type: string
  severity: string
  projectId?: string
  videoId?: string
  sessionId?: string
  ipAddress?: string
  referer?: string
  details?: any
  wasBlocked: boolean
  createdAt: string
  project?: {
    id: string
    title: string
    slug: string
  }
}

interface SecurityEventsResponse {
  events: SecurityEvent[]
  pagination: {
    page: number
    limit: number
    total: number
    pages: number
  }
  stats: Array<{
    type: string
    count: number
  }>
}

interface RateLimitEntry {
  key: string
  lockoutUntil: number
  count: number
  type: string
}

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const
const DEFAULT_PAGE_SIZE = 10

const SEVERITY_STYLES = {
  CRITICAL: { className: 'text-destructive', icon: XCircle },
  WARNING: { className: 'text-warning', icon: AlertTriangle },
  INFO: { className: 'text-primary', icon: Info },
}
const DEFAULT_SEVERITY_STYLE = SEVERITY_STYLES.INFO

export default function SecurityEventsClient() {
  const t = useTranslations('security')
  const tc = useTranslations('common')
  const SEVERITY_OPTIONS = [
    { value: 'CRITICAL', label: t('critical') },
    { value: 'WARNING', label: t('warning') },
    { value: 'INFO', label: t('info') },
  ]

  const [events, setEvents] = useState<SecurityEvent[]>([])
  const [pagination, setPagination] = useState({ page: 1, limit: DEFAULT_PAGE_SIZE, total: 0, pages: 0 })
  const [stats, setStats] = useState<Array<{ type: string; count: number }>>([])
  const [loading, setLoading] = useState(true)
  // 读失败与「读到了但没事件」必须是两种界面状态：把 403 或网络错误画成空列表，
  // 看的人会以为系统里真的干干净净。null = 这一次读成功了（或压根没发请求）。
  const [loadFailure, setLoadFailure] = useState<'dashboard-off' | 'failed' | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [typeFilter, setTypeFilter] = useState<Set<string> | null>(null) // null = not initialized yet
  const [severityFilter, setSeverityFilter] = useState<Set<string>>(new Set(SEVERITY_OPTIONS.map(o => o.value)))
  const [expandedDetails, setExpandedDetails] = useState<Set<string>>(new Set())
  const [rateLimits, setRateLimits] = useState<RateLimitEntry[]>([])
  const [showRateLimitsModal, setShowRateLimitsModal] = useState(false)
  const [showCleanupModal, setShowCleanupModal] = useState(false)
  // "Now" snapshot for lockout-active checks. Updated every 30s and on modal open
  // so we don't call Date.now() during render (purity rule).
  const [nowMs, setNowMs] = useState<number>(0)
  useEffect(() => {
    setNowMs(Date.now())
    if (!showRateLimitsModal) return
    const interval = setInterval(() => setNowMs(Date.now()), 30 * 1000)
    return () => clearInterval(interval)
  }, [showRateLimitsModal])

  // The request as one stable string. Filters live here rather than in the callback's
  // dependencies, so a response that only refreshes stats or completes the filter's
  // initial value cannot change the query and make the first page load twice.
  const eventsQuery = useMemo(() => {
    if ((typeFilter !== null && typeFilter.size === 0) || severityFilter.size === 0) return null

    const params = new URLSearchParams({
      page: pagination.page.toString(),
      limit: pagination.limit.toString(),
    })

    // Send comma-separated values if filtering (not showing all)
    if (typeFilter !== null && typeFilter.size > 0 && typeFilter.size < stats.length) {
      params.append('type', Array.from(typeFilter).join(','))
    }
    if (severityFilter.size > 0 && severityFilter.size < SEVERITY_OPTIONS.length) {
      params.append('severity', Array.from(severityFilter).join(','))
    }

    return params.toString()
  }, [pagination.page, pagination.limit, typeFilter, severityFilter, stats.length, SEVERITY_OPTIONS.length])

  const loadEvents = useCallback(async () => {
    setLoading(true)

    // If filters are initialized but empty, show no results
    if (eventsQuery === null) {
      setEvents([])
      setPagination(p => ({ ...p, total: 0, pages: 0 }))
      setLoadFailure(null)
      setLoading(false)
      return
    }

    try {
      const response = await apiFetch(`/api/security/events?${eventsQuery}`)
      // 403 是「平台设置里把看板关了」，不是「没有事件」。这一支不渲染空列表文案，
      // 否则会画出三个 0 加一句「未发现安全事件」，而库里其实有几百条。
      if (response.status === 403) {
        setEvents([])
        setStats([])
        setPagination(p => ({ ...p, total: 0, pages: 0 }))
        setLoadFailure('dashboard-off')
        return
      }
      if (!response.ok) throw new Error(t('failedToLoadEvents'))

      const data: SecurityEventsResponse = await response.json()
      setEvents(data.events)
      setPagination(data.pagination)
      setStats(data.stats)
      setLoadFailure(null)
    } catch (error) {
      logError('Error loading security events:', error)
      setLoadFailure('failed')
    } finally {
      setLoading(false)
    }
  }, [eventsQuery, t])

  // Initialize type filter with all types on first load only
  useEffect(() => {
    if (typeFilter === null && stats.length > 0) {
      setTypeFilter(new Set(stats.map(s => s.type)))
    }
  }, [typeFilter, stats])

  const loadRateLimits = useCallback(async () => {
    try {
      const response = await apiFetch('/api/security/rate-limits')
      if (!response.ok) throw new Error(t('failedToLoadRateLimits'))

      const data = await response.json()
      setRateLimits(data.entries || [])
    } catch (error) {
      logError('Error loading rate limits:', error)
    }
  }, [t])

  const handleUnblockRateLimit = async (key: string) => {
    if (!await appConfirm(t('unblockConfirm'))) {
      return
    }

    try {
      const data = await apiDelete('/api/security/rate-limits', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key })
      })

      appAlert(data.message)
      loadRateLimits()
    } catch (error) {
      appAlert(t('failedToUnblock'))
    }
  }

  const handleClearAllRateLimits = async () => {
    if (!await appConfirm(t('clearAllConfirm'))) {
      return
    }

    try {
      const data = await apiDelete('/api/security/rate-limits', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearAll: true })
      })

      appAlert(data.message)
      loadRateLimits()
    } catch (error) {
      appAlert(t('failedToClearAll'))
    }
  }

  useEffect(() => {
    loadEvents()
  }, [loadEvents])

  useEffect(() => {
    if (showRateLimitsModal) {
      loadRateLimits()
    }
  }, [showRateLimitsModal, loadRateLimits])

  // Prime rate limit data so counts show immediately
  useEffect(() => {
    loadRateLimits()
  }, [loadRateLimits])

  const toggleDetails = (eventId: string) => {
    setExpandedDetails(prev => {
      const newSet = new Set(prev)
      if (newSet.has(eventId)) {
        newSet.delete(eventId)
      } else {
        newSet.add(eventId)
      }
      return newSet
    })
  }

  const handleDeleteOld = async (days: number) => {
    const confirmMessage = days === 0
      ? t('deleteAllConfirm')
      : t('deleteOlderConfirm', { days })

    if (!await appConfirm(confirmMessage)) {
      return
    }

    setDeleting(true)
    try {
      const data = await apiDelete('/api/security/events', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(days === 0 ? { olderThan: 0, confirmAll: true } : { olderThan: days })
      })

      appAlert(data.message)
      loadEvents()
    } catch (error) {
      appAlert(t('failedToDeleteEvents'))
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="space-y-4">
      <>
        <div>
          <h1 className="text-2xl font-semibold tracking-normal">{t('title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t('description')}
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <FilterDropdown
            groups={[
              {
                key: 'type',
                label: t('eventType'),
                options: stats.map(s => ({ value: s.type, label: formatSecurityEventType(s.type) })),
                selected: typeFilter ?? new Set(),
                onChange: setTypeFilter,
              },
              {
                key: 'severity',
                label: t('severity'),
                options: SEVERITY_OPTIONS,
                selected: severityFilter,
                onChange: setSeverityFilter,
              },
            ]}
          />
          <Button
            onClick={loadEvents}
            variant="outline"
            size="sm"
            disabled={loading}
            title={tc('refresh')}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline ml-2">{tc('refresh')}</span>
          </Button>
          <Button
            onClick={() => setShowRateLimitsModal(true)}
            variant="outline"
            size="sm"
            title={t('rateLimits')}
          >
            <Unlock className="w-4 h-4" />
            <span className="hidden sm:inline ml-2">{t('rateLimits')}</span>
            {rateLimits.length > 0 && (
              <span className="ml-1 text-xs tabular-nums">({rateLimits.length})</span>
            )}
          </Button>
          <Button
            onClick={() => setShowCleanupModal(true)}
            variant="destructive"
            size="sm"
            title={t('deleteEvents')}
          >
            <Trash2 className="w-4 h-4" />
            <span className="hidden sm:inline ml-2">{tc('delete')}</span>
          </Button>
        </div>

        {/* Stats Overview —— 只在这一页真的读到数据时才画数字，否则三个 0 会被读成「什么都没发生」 */}
        {!loading && !loadFailure && (
          <Card className="p-3">
            <div className="flex flex-wrap items-center gap-6">
              <div className="flex items-center gap-2">
                <div className="rounded-md p-1.5 flex-shrink-0 bg-foreground/5 dark:bg-foreground/10">
                  <Shield className="w-4 h-4 text-primary" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">{t('events')}</p>
                  <p className="text-base font-semibold tabular-nums">{pagination.total.toLocaleString()}</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <div className="rounded-md p-1.5 flex-shrink-0 bg-foreground/5 dark:bg-foreground/10">
                  <Tag className="w-4 h-4 text-primary" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">{t('types')}</p>
                  <p className="text-base font-semibold tabular-nums">{stats.length}</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <div className="rounded-md p-1.5 flex-shrink-0 bg-foreground/5 dark:bg-foreground/10">
                  <XCircle className="w-4 h-4 text-primary" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">{t('blocked')}（本页）</p>
                  <p className="text-base font-semibold tabular-nums">{events.filter(e => e.wasBlocked).length}</p>
                </div>
              </div>
            </div>
          </Card>
        )}

        {/* Events List */}
        <Card className="overflow-hidden">
          {!loadFailure && (
            <>
              <div className="flex items-center justify-between px-3 py-2 border-b bg-muted/30">
                <span className="text-sm font-medium">{t('title')}</span>
                <span className="text-xs text-muted-foreground">
                  {t('showing', { count: events.length, total: pagination.total })} · {t('timeZoneNote')}
                </span>
              </div>
              {/* Table Header */}
              <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 text-xs text-muted-foreground bg-muted/20 border-b">
                <span className="w-20 flex-shrink-0">{t('severity')}</span>
                <span className="flex-1 min-w-0">{t('eventType')}</span>
                <span className="w-28 hidden md:block">{t('ipAddress')}</span>
                <span className="w-32 hidden lg:block">{tc('date')}</span>
                <span className="w-8 text-center">{t('block')}</span>
                <span className="w-4"></span>
              </div>
            </>
          )}
          <div>
            {loading ? (
              <div className="text-center py-8 text-muted-foreground">{t('loadingEvents')}</div>
            ) : loadFailure === 'dashboard-off' ? (
              <div role="alert" className="px-4 py-8">
                <p className="text-sm font-medium text-foreground">{t('dashboardOffTitle')}</p>
                <p className="mt-1 text-sm text-muted-foreground">{t('dashboardOffHint')}</p>
                <Button asChild variant="outline" size="sm" className="mt-3">
                  <Link href="/platform/settings">{t('openSecuritySettings')}</Link>
                </Button>
              </div>
            ) : loadFailure === 'failed' ? (
              <div role="alert" className="px-4 py-8">
                <p className="text-sm font-medium text-foreground">{t('loadFailedTitle')}</p>
                <p className="mt-1 text-sm text-muted-foreground">{t('loadFailedHint')}</p>
                <Button variant="outline" size="sm" className="mt-3" onClick={loadEvents}>
                  <RefreshCw className="w-4 h-4 mr-2" />
                  {tc('retry')}
                </Button>
              </div>
            ) : events.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">{t('noEvents')}</div>
            ) : (
              <div className="divide-y">
                {events.map((event) => {
                  const isExpanded = expandedDetails.has(event.id)
                  const severityStyle = SEVERITY_STYLES[event.severity as keyof typeof SEVERITY_STYLES] ?? DEFAULT_SEVERITY_STYLE
                  const severityColor = severityStyle.className
                  const SeverityIcon = severityStyle.icon
                  // 同一列的筛选器已经是「关键／警告／信息」，行里再画 CRITICAL 就是两套话。
                  const severityLabel = SEVERITY_OPTIONS.find(option => option.value === event.severity)?.label ?? event.severity

                  return (
                    <div
                      key={event.id}
                      className="text-sm hover:bg-accent/30 transition-colors cursor-pointer"
                      onClick={() => toggleDetails(event.id)}
                    >
                      {/* Table Row */}
                      <div className="flex items-center gap-2 px-3 py-2">
                        {/* Severity */}
                        <div className="w-20 flex-shrink-0 flex items-center gap-1.5">
                          <SeverityIcon className={`w-4 h-4 flex-shrink-0 ${severityColor}`} />
                          <span className={`text-xs font-medium hidden sm:inline ${severityColor}`}>
                            {severityLabel}
                          </span>
                        </div>
                        {/* Event Type */}
                        <span className="flex-1 min-w-0 font-medium truncate">
                          {formatSecurityEventType(event.type)}
                        </span>
                        {/* IP Address */}
                        <span className="w-28 text-xs text-muted-foreground truncate hidden md:block">
                          {event.ipAddress ? formatIpAddress(event.ipAddress) : '-'}
                        </span>
                        {/* Date */}
                        <span className="w-32 text-xs text-muted-foreground whitespace-nowrap hidden lg:block">
                          {formatBeijingDateTime(event.createdAt)}
                        </span>
                        {/* Blocked */}
                        <span className="w-8 flex justify-center">
                          {event.wasBlocked ? (
                            <span title={t('blocked')}>
                              <ShieldX className="w-4 h-4 text-destructive" />
                            </span>
                          ) : (
                            <span className="text-muted-foreground/50">-</span>
                          )}
                        </span>
                        {/* Chevron */}
                        {isExpanded ? (
                          <ChevronDown className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                        )}
                      </div>

                      {/* Expanded Details */}
                      {isExpanded && (
                        <div className="px-3 pb-3 bg-muted/20">
                          <div className="pl-6 space-y-2">
                            {/* Description */}
                            <div className="text-xs text-muted-foreground border-l-2 border-primary pl-2 py-1">
                              {getSecurityEventDescription(event.type)}
                            </div>

                            {/* Details Grid */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-xs">
                              {event.ipAddress && (
                                <div className="flex gap-2">
                                  <span className="text-muted-foreground">{t('ip')}:</span>
                                  <span className="break-all">{formatIpAddress(event.ipAddress)}</span>
                                </div>
                              )}
                              {event.sessionId && (
                                <div className="flex gap-2">
                                  <span className="text-muted-foreground">{t('session')}:</span>
                                  <span className="break-all">{formatSessionId(event.sessionId)}</span>
                                </div>
                              )}
                              {event.project && (
                                <div className="flex gap-2">
                                  <span className="text-muted-foreground">{t('project')}:</span>
                                  <span>{event.project.title}</span>
                                </div>
                              )}
                              <div className="flex gap-2 sm:hidden">
                                <span className="text-muted-foreground">{t('time')}:</span>
                                <span>{formatBeijingDateTime(event.createdAt)}</span>
                              </div>
                              {event.referer && (
                                <div className="flex gap-2 sm:col-span-2">
                                  <span className="text-muted-foreground">{t('referer')}:</span>
                                  <span className="break-all">{event.referer}</span>
                                </div>
                              )}
                              <div className="flex gap-2">
                                <span className="text-muted-foreground">{t('category')}:</span>
                                <span>{getSecurityEventCategory(event.type)}</span>
                              </div>
                            </div>

                            {/* Technical Details - shown inline */}
                            {event.details && (
                              <div className="text-xs">
                                <span className="text-muted-foreground">{t('technicalDetails')}:</span>
                                <pre className="mt-1 bg-muted/50 p-2 rounded border overflow-auto max-h-32">
                                  {JSON.stringify(event.details, null, 2)}
                                </pre>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            {/* Pagination */}
            {(pagination.pages > 1 || pagination.total > DEFAULT_PAGE_SIZE) && (
              <div className="flex items-center justify-between px-3 py-2 border-t">
                <Button
                  onClick={(e) => { e.stopPropagation(); setPagination(p => ({ ...p, page: p.page - 1 })) }}
                  disabled={pagination.page === 1 || loading}
                  variant="outline"
                  size="sm"
                >
                  {tc('previous')}
                </Button>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-muted-foreground">
                    {tc('pageOf', { page: pagination.page, pages: pagination.pages })}
                  </span>
                  <select
                    value={pagination.limit}
                    onChange={(e) => setPagination(p => ({ ...p, limit: Number(e.target.value), page: 1 }))}
                    className="text-xs border rounded px-1.5 py-1 bg-background text-foreground"
                  >
                    {PAGE_SIZE_OPTIONS.map(size => (
                      <option key={size} value={size}>{size} {t('perPage')}</option>
                    ))}
                  </select>
                </div>
                <Button
                  onClick={(e) => { e.stopPropagation(); setPagination(p => ({ ...p, page: p.page + 1 })) }}
                  disabled={pagination.page === pagination.pages || loading}
                  variant="outline"
                  size="sm"
                >
                  {tc('next')}
                </Button>
              </div>
            )}
          </div>
        </Card>
      </>

      {/* Cleanup Modal */}
      <Dialog open={showCleanupModal} onOpenChange={setShowCleanupModal}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Trash2 className="w-5 h-5 text-destructive" />
              {t('deleteEvents')}
            </DialogTitle>
            <DialogDescription>
              {t('deleteEventsDescription')}
            </DialogDescription>
          </DialogHeader>
          <div data-dialog-actions="" className="grid gap-2 py-2">
            <Button
              onClick={() => { handleDeleteOld(7); setShowCleanupModal(false) }}
              variant="outline"
              className="justify-start"
              disabled={deleting}
            >
              {t('deleteOlderThan7')}
            </Button>
            <Button
              onClick={() => { handleDeleteOld(30); setShowCleanupModal(false) }}
              variant="outline"
              className="justify-start"
              disabled={deleting}
            >
              {t('deleteOlderThan30')}
            </Button>
            <Button
              onClick={() => { handleDeleteOld(90); setShowCleanupModal(false) }}
              variant="outline"
              className="justify-start"
              disabled={deleting}
            >
              {t('deleteOlderThan90')}
            </Button>
            <Button
              onClick={() => { handleDeleteOld(0); setShowCleanupModal(false) }}
              variant="destructive"
              className="justify-start"
              disabled={deleting}
            >
              {t('deleteAllEvents')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Rate Limits Modal */}
      <Dialog open={showRateLimitsModal} onOpenChange={setShowRateLimitsModal}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Unlock className="w-5 h-5 text-primary" />
              {t('activeRateLimits')}
            </DialogTitle>
            <DialogDescription>
              {t('rateLimitsDescription')} · {t('timeZoneNote')}
            </DialogDescription>
          </DialogHeader>
          <div className="py-4">
            {rateLimits.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                {t('noRateLimits')}
              </div>
            ) : (
              <div className="space-y-2 max-h-[60vh] overflow-y-auto">
                {rateLimits.map((entry) => (
                  <div key={entry.key} className="border rounded-lg p-3">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <div className="flex-1 min-w-0">
                        {/* 解锁是按 key 解的：不把这串说出来的话，按下去不知道动的是哪个 IP 或账号。 */}
                        <PlatformCopyValue label={t('unblockTarget')} value={entry.key} className="mb-1" />
                        <div className="font-medium text-sm">{tc('type')}: {entry.type}</div>
                        <div className="text-xs text-muted-foreground">
                          {t('failedAttempts', { count: entry.count })}
                        </div>
                        <div className="text-xs text-muted-foreground break-words">
                          {t('lockedUntil', { date: formatBeijingDateTime(entry.lockoutUntil) })}
                        </div>
                      </div>
                      {entry.lockoutUntil > nowMs ? (
                        <Button
                          onClick={() => handleUnblockRateLimit(entry.key)}
                          variant="outline"
                          size="sm"
                        >
                          <Unlock className="w-4 h-4 mr-2" />
                          {t('unblock')}
                        </Button>
                      ) : (
                        <div className="text-xs text-muted-foreground">
                          {t('lockExpired')}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <DialogFooter className="flex-col sm:flex-row gap-2">
            {rateLimits.length > 0 && (
              <Button variant="destructive" size="sm" onClick={handleClearAllRateLimits} className="sm:mr-auto">
                {t('clearAllRateLimits')}
              </Button>
            )}
            <Button variant="ghost" onClick={() => setShowRateLimitsModal(false)}>
              {tc('close')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
