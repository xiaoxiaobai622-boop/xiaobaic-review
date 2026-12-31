'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, Loader2, MessageCircle, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslations } from 'next-intl'
import { apiFetch } from '@/lib/api-client'
import { setTokens } from '@/lib/token-store'
import { setActiveTeamId } from '@/lib/team-store'
import motion from '@/components/ui/surface-motion.module.css'
import { usePresence } from '@/hooks/usePresence'

interface WechatMiniQrLoginSuccess {
  status: 'success'
  user?: {
    id: string
    nickname?: string | null
    avatarUrl?: string | null
    linked?: boolean
  } | null
  returnUrl: string
  needsOnboarding?: boolean
  adminTokens?: {
    accessToken: string
    refreshToken: string
  } | null
}

interface WechatMiniQrLoginProps {
  returnUrl: string
  mode?: 'login' | 'bind'
  onSuccess?: (data: WechatMiniQrLoginSuccess) => void
  onBound?: () => void
  className?: string
  children?: ReactNode
  inline?: boolean
}

type QrPhase = 'idle' | 'loading' | 'ready' | 'error' | 'success'

export function WechatMiniQrLogin({
  returnUrl,
  mode = 'login',
  onSuccess,
  onBound,
  className,
  children,
  inline = false,
}: WechatMiniQrLoginProps) {
  const ta = useTranslations('auth')
  const [open, setOpen] = useState(Boolean(inline))
  const modalPresence = usePresence(open, 150)
  const [phase, setPhase] = useState<QrPhase>('idle')
  const [qrImage, setQrImage] = useState('')
  const [message, setMessage] = useState('')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cancelledRef = useRef(false)
  const inlineStartedRef = useRef(false)
  const qrIdRef = useRef('')

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const close = useCallback(() => {
    cancelledRef.current = true
    clearTimer()
    setOpen(false)
    setPhase('idle')
    setQrImage('')
    setMessage('')
  }, [clearTimer])

  const pollStatus = useCallback(async () => {
    if (cancelledRef.current) return

    try {
      const statusUrl = qrIdRef.current
        ? `/api/auth/wechat/mini/qr/status?qrId=${encodeURIComponent(qrIdRef.current)}`
        : '/api/auth/wechat/mini/qr/status'
      const response = await fetch(statusUrl, { cache: 'no-store' })
      const data = await response.json()
      if (cancelledRef.current) return

      // 绑定模式成功
      if (data.status === 'bound') {
        setPhase('success')
        setMessage(ta('wechatBindSuccess'))
        onBound?.()
        timerRef.current = setTimeout(close, 800)
        return
      }

      if (data.status === 'success') {
        // A fresh login must not inherit the previous session's team choice.
        setActiveTeamId(null)
        if (data.adminTokens?.accessToken && data.adminTokens?.refreshToken) {
          setTokens({
            accessToken: data.adminTokens.accessToken,
            refreshToken: data.adminTokens.refreshToken,
          })
        }

        setPhase('success')
        setMessage(ta('loginSuccess'))
        if (inline) {
          const target = data.returnUrl || returnUrl || '/studio/projects'
          window.location.href = target
          return
        }
        onSuccess?.(data)
        timerRef.current = setTimeout(close, 450)
        return
      }

      if (data.status === 'expired') {
        setPhase('error')
        setMessage(ta('qrExpired'))
        return
      }

      if (data.status === 'error') {
        setPhase('error')
        setMessage(ta('qrStatusFailed'))
        return
      }

      if (data.status === 'confirming') {
        setMessage(ta('scanOpenMini'))
      } else {
        setMessage(ta('pleaseScanWechat'))
      }
      timerRef.current = setTimeout(pollStatus, 2000)
    } catch {
      timerRef.current = setTimeout(pollStatus, 2500)
    }
  }, [close, inline, onBound, onSuccess, returnUrl, ta])

  const start = useCallback(async () => {
    cancelledRef.current = false
    setOpen(true)
    setPhase('loading')
    setMessage(ta('generatingQr'))

    try {
      const response = await apiFetch('/api/auth/wechat/mini/qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ returnUrl, mode }),
      })
      const data = await response.json()
      if (cancelledRef.current) return

      if (!response.ok) {
        throw new Error(data.error || ta('qrGenerateFailed'))
      }

      setQrImage(data.qrImage)
      qrIdRef.current = data.qrId || ''
      setPhase('ready')
      setMessage(ta('pleaseScanWechat'))
      void pollStatus()
    } catch (error) {
      if (cancelledRef.current) return
      setPhase('error')
      setMessage(error instanceof Error ? error.message : ta('qrGenerateFailed'))
    }
  }, [mode, pollStatus, returnUrl, ta])

  useEffect(() => {
    if (inline && !inlineStartedRef.current) {
      inlineStartedRef.current = true
      void start()
    }
  }, [inline, start])

  useEffect(() => {
    return () => {
      cancelledRef.current = true
      clearTimer()
    }
  }, [clearTimer])

  const qrContent = (
    <>
      {!inline && (
        <h2 id="wechat-qr-login-title" className="text-[19px] font-semibold leading-7 text-foreground">
          {mode === 'bind' ? ta('bindWechat') : ta('wechatQrLogin')}
        </h2>
      )}
      <p className="mt-2 min-h-10 text-sm leading-6 text-muted-foreground">{message}</p>

      <div className="mx-auto mt-5 flex aspect-square w-full max-w-[280px] items-center justify-center rounded-lg border border-border bg-muted/30">
        {phase === 'loading' && <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />}
        {phase === 'ready' && qrImage && (
          <img src={qrImage} alt={ta('qrImageAlt')} className="size-full max-h-[272px] max-w-[272px] object-contain" />
        )}
        {phase === 'success' && <Check className="h-10 w-10 text-[#07c160]" />}
        {phase === 'error' && (
          <button
            type="button"
            className="text-sm font-medium text-primary hover:underline"
            onClick={start}
          >
            {ta('retryQr')}
          </button>
        )}
      </div>
    </>
  )

  if (inline) {
    return (
      <div className={className}>
        {qrContent}
      </div>
    )
  }

  return (
    <>
      <Button type="button" variant="outline" className={className} onClick={start}>
        {children || (
          <>
            <MessageCircle className="mr-2 h-4 w-4" />
            {ta('wechatQrLogin')}
          </>
        )}
      </Button>

      {modalPresence.mounted && createPortal(
        <div
          data-state={modalPresence.state}
          aria-hidden={!open || undefined}
          inert={!open || undefined}
          className={`${motion.surface} ${motion.overlay} fixed inset-0 z-[120] flex items-center justify-center bg-black/35 dark:bg-black/65 p-4`}
          role="dialog"
          aria-modal="true"
          aria-labelledby="wechat-qr-login-title"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) close()
          }}
        >
          <div
            data-state={modalPresence.state}
            className={`${motion.surface} ${motion.modalCard} relative w-full max-w-[360px] max-h-[calc(100dvh-2rem)] overflow-y-auto p-6 text-center rounded-2xl border border-border/70 bg-popover text-popover-foreground shadow-xl`}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="absolute right-2 top-2 size-9 rounded-full text-muted-foreground [@media(any-pointer:coarse)]:min-h-[54px] [@media(any-pointer:coarse)]:min-w-[54px]"
              onClick={close}
              aria-label={ta('closeWechatLogin')}
            >
              <X className="h-4 w-4" />
            </Button>
            {qrContent}
          </div>
        </div>,
        document.body
      )}
    </>
  )
}
