'use client'

import { appAlert, appConfirm } from '@/components/AppDialogProvider'

import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronDown, LoaderCircle } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { apiFetch } from '@/lib/api-client'
import { cn } from '@/lib/utils'
import ReviewPopup from '@/components/ReviewPopup'
import { SharedHover } from '@/components/ui/SharedHover'
import popupStyles from '@/components/review-popup.module.css'
import {
  getEffectiveVideoReviewStatus,
  VIDEO_REVIEW_STATUS_OPTIONS,
  type VideoReviewStatus,
} from '@/lib/video-review-status'

export type { VideoReviewStatus } from '@/lib/video-review-status'

interface VideoReviewStatusControlProps {
  value: VideoReviewStatus | null
  loading?: boolean
  disabled?: boolean
  indeterminate?: boolean
  hideEmptyLabel?: boolean
  overlay?: boolean
  onValueChange: (value: VideoReviewStatus | null) => void
  className?: string
}

export function VideoReviewStatusControl({
  value,
  loading = false,
  disabled = false,
  indeterminate = false,
  hideEmptyLabel = false,
  overlay = false,
  onValueChange,
  className,
}: VideoReviewStatusControlProps) {
  const t = useTranslations('videos')
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const isDisabled = disabled || loading
  const currentOption = VIDEO_REVIEW_STATUS_OPTIONS.find(option => option.value === value)
  const triggerLabel = !currentOption && hideEmptyLabel ? null : (
    <span className="flex min-w-0 items-center gap-2">
      <span
        aria-hidden="true"
        className={cn(
          'h-2.5 w-2.5 shrink-0 rounded-full sm:h-[10px] sm:w-[10px]',
          !currentOption && 'border-2 border-muted-foreground/55 bg-transparent'
        )}
        style={currentOption ? { backgroundColor: currentOption.dotColor } : undefined}
      />
      <span className="truncate">
        {currentOption ? t(currentOption.labelKey) : t('setReviewStatus')}
      </span>
      {loading && <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" />}
    </span>
  )

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-tutorial="approve-btn"
        data-review-popup-trigger
        disabled={isDisabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t('setReviewStatus')}
        title={loading ? t('updatingReviewStatus') : currentOption ? `${t(currentOption.labelKey)} · ${t('setReviewStatus')}` : t('setReviewStatus')}
        onClick={() => {
          if (isDisabled) return
          setOpen(current => !current)
        }}
        className={
          overlay
            ? cn('absolute inset-0 z-[1] h-full w-full cursor-pointer rounded-[6px] border-0 bg-transparent p-0 opacity-0 focus:outline-none', className)
            : cn(
                'relative inline-flex h-[28px] w-auto min-w-[132px] shrink-0 items-center justify-center gap-2 rounded-[6px] border-0 bg-muted px-8 text-xs font-medium text-foreground shadow-none transition-colors hover:bg-foreground/[0.08] dark:hover:bg-foreground/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 sm:rounded-[8px] sm:text-[13px]',
                open && 'bg-foreground/[0.08] dark:bg-foreground/[0.14]',
                className
              )
        }
      >
        {triggerLabel}
        {!overlay && (
          <ChevronDown
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 opacity-60 transition-transform duration-150',
              open && 'rotate-180'
            )}
          />
        )}
      </button>
      <ReviewPopup
        id={menuId}
        open={open && !isDisabled}
        onOpenChange={setOpen}
        anchor={triggerRef}
        label={t('setReviewStatus')}
        role="menu"
        side="bottom"
        align="start"
        width={196}
      >
        <SharedHover radius={4} graceMs={80}>
          {VIDEO_REVIEW_STATUS_OPTIONS.map(option => {
            const checked = !indeterminate && value === option.value
            return (
              <button
                key={option.value}
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                data-hover-item=""
                onClick={() => {
                  setOpen(false)
                  if (indeterminate || value !== option.value) {
                    onValueChange(option.value)
                  }
                }}
                className={popupStyles.item}
              >
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: option.dotColor }}
                />
                <span className="min-w-0 flex-1 truncate">{t(option.labelKey)}</span>
                {checked && <Check className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />}
              </button>
            )
          })}
          <div className="my-1 border-t border-border/60" />
          <button
            type="button"
            role="menuitemradio"
            aria-checked={!indeterminate && value === null}
            disabled={!indeterminate && value === null}
            data-hover-item={!indeterminate && value === null ? undefined : ''}
            onClick={() => {
              setOpen(false)
              onValueChange(null)
            }}
            className={cn(
              popupStyles.item,
              'text-muted-foreground disabled:cursor-not-allowed disabled:opacity-45'
            )}
          >
            <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full border-2 border-muted-foreground/45" />
            <span className="min-w-0 flex-1 truncate">{t('removeReviewStatus')}</span>
          </button>
        </SharedHover>
      </ReviewPopup>
    </>
  )
}

interface VideoReviewStatusSelectProps {
  projectId: string
  video: {
    id: string
    approved?: boolean
    reviewStatus?: VideoReviewStatus | null
  } | null
  onUpdated?: () => void | Promise<void>
  className?: string
}

export default function VideoReviewStatusSelect({
  projectId,
  video,
  onUpdated,
  className,
}: VideoReviewStatusSelectProps) {
  const t = useTranslations('videos')
  const [loading, setLoading] = useState(false)

  const currentStatus = getEffectiveVideoReviewStatus(video)
  const [displayStatus, setDisplayStatus] = useState<VideoReviewStatus | null>(currentStatus)

  useEffect(() => {
    setDisplayStatus(currentStatus)
  }, [currentStatus, video?.id])

  const updateStatus = async (nextStatus: VideoReviewStatus | null) => {
    if (!video || loading) return
    if (nextStatus === displayStatus) return
    if (nextStatus === null && !(await appConfirm(t('removeReviewStatusConfirm')))) return

    const previousStatus = displayStatus
    setDisplayStatus(nextStatus)
    setLoading(true)
    try {
      const isApproving = nextStatus === 'APPROVED'
      const response = await apiFetch(
        isApproving
          ? `/api/projects/${projectId}/approve`
          : `/api/projects/${projectId}/review-status`,
        {
          method: isApproving ? 'POST' : 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            selectedVideoId: video.id,
            ...(!isApproving && { reviewStatus: nextStatus }),
          }),
        }
      )

      if (!response.ok) {
        const errorData = await response.json().catch(() => null)
        throw new Error(errorData?.error || t('failedToUpdateReviewStatus'))
      }

      await onUpdated?.()
    } catch (error) {
      setDisplayStatus(previousStatus)
      appAlert(error instanceof Error ? error.message : t('failedToUpdateReviewStatus'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <VideoReviewStatusControl
      value={displayStatus}
      loading={loading}
      disabled={!video}
      onValueChange={updateStatus}
      className={className}
    />
  )
}
