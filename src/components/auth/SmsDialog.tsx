'use client'

import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { ArrowRight, Check, RefreshCw, X } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { getDeviceAuthHeaders } from '@/lib/device-id'
import { apiFetch } from '@/lib/api-client'

type Mode = 'puzzle' | 'text'
export type SmsTarget = { purpose: 'login' | 'bind' | 'send-old' | 'send-new'; phone?: string; token?: string }
type Challenge = { id: string; image: string; mode: Mode; piece?: string; y?: number; ttl: number; fallback: boolean }
const distance = 528

export default function SmsDialog({ target, finish }: { target: SmsTarget; finish: (sent: boolean) => void }) {
  const t = useTranslations('smsSecurity')
  const [open, setOpen] = useState(true)
  const [challenge, setChallenge] = useState<Challenge>()
  const [position, setPosition] = useState(0)
  const [text, setText] = useState('')
  const [status, setStatus] = useState('loading')
  const submitting = useRef(false)
  const controller = useRef<AbortController | null>(null)
  const slider = useRef<HTMLInputElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const busy = status === 'sending' || status === 'sent' || status === 'loading'
  const ready = status === 'ready'
  const puzzle = challenge?.mode !== 'text'
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  async function post(path: string, data: object) {
    controller.current?.abort()
    const abort = new AbortController()
    controller.current = abort
    const fetcher = target.purpose === 'login' ? fetch : apiFetch
    const timeout = setTimeout(() => abort.abort(), 20000)
    const response = await fetcher(path, {
      method: 'POST', signal: abort.signal,
      headers: { 'Content-Type': 'application/json', ...getDeviceAuthHeaders() },
      body: JSON.stringify(data),
    }).finally(() => clearTimeout(timeout))
    const result = await response.json()
    if (abort.signal.aborted) return
    if (!response.ok) {
      setStatus(['limited','expired','incorrect','unknown','invalid'].includes(result.error) ? result.error : 'unavailable')
      return
    }
    return result
  }

  async function load(mode?: Mode) {
    submitting.current = false
    setStatus('loading')
    setPosition(0)
    setText('')
    try {
      const result = await post('/api/auth/sms/challenge', {...target, mode})
      if (result) {
        setChallenge(result)
        setStatus('ready')
      }
    } catch (error) {
      if (controller.current && (!(error instanceof Error && error.name === 'AbortError') || controller.current.signal.aborted)) setStatus('unavailable')
    }
  }

  useEffect(() => {
    void load()
    return () => {
      controller.current?.abort()
      if (timer.current) clearTimeout(timer.current)
    }
    // A dialog owns one immutable target for its lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!ready || !challenge) return
    const element = puzzle ? slider.current : input.current
    element?.focus({preventScroll:true})
    const expiry = setTimeout(() => setStatus('expired'), challenge.ttl)
    return () => clearTimeout(expiry)
  }, [ready,challenge,puzzle])

  function close(sent: boolean) {
    controller.current?.abort()
    controller.current = null
    setOpen(false)
    timer.current = setTimeout(() => finish(sent), 160)
  }

  async function submit(answer: string) {
    if (!ready || !challenge || !open || submitting.current) return
    submitting.current = true
    setStatus('sending')
    const account = target.purpose.startsWith('send-')
    try {
      const result = await post(account ? '/api/account/phone' : '/api/auth/sms/send-code', {
        action: account ? target.purpose : undefined, intent: account ? undefined : target.purpose,
        phone: target.phone, token: target.token, id: challenge.id, answer,
      })
      if (result?.success) {
        setStatus('sent')
        timer.current = setTimeout(() => close(true), 500)
      }
    } catch {
      setStatus('unknown')
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!next && status !== 'sending' && status !== 'sent') close(false) }}>
      <DialogContent hideClose className="z-[200] max-w-[390px] gap-3 rounded-[28px] bg-popover p-5 sm:p-6"
        overlayProps={{className:'z-[199] bg-black/50'}}
        onOpenAutoFocus={event => {
          event.preventDefault()
          closeButton.current?.focus()
        }}
        onCloseAutoFocus={event => event.preventDefault()}>
        <div className="flex items-center justify-between">
          <DialogTitle className="text-xl font-medium">{t('title')}</DialogTitle>
          <button type="button" ref={closeButton} disabled={status === 'sending' || status === 'sent'}
            className="grid size-[48px] place-items-center rounded-full hover:bg-foreground/10 disabled:opacity-40"
            aria-label={t('close')} onClick={() => close(false)}><X size={20}/></button>
        </div>
        <DialogDescription className="text-sm">{t(puzzle ? 'drag' : 'type')}</DialogDescription>
        <div className="grid aspect-video w-full place-items-center overflow-hidden rounded-2xl bg-muted">
          {challenge && (puzzle ? (
            <div className="relative w-full select-none">
              <img alt={t('board')} draggable={false} src={challenge.image} className="block w-full"/>
              <img alt="" draggable={false} src={challenge.piece} className="absolute drop-shadow-md"
                style={{width:'17.5%', top:(challenge.y ?? 0)/3.6+'%', left:position/6.4+'%'}}/>
            </div>
          ) : (
            <button type="button" disabled={busy} aria-label={t('refresh')} onClick={() => void load('text')}>
              <img className="w-full" alt={t('type')} src={challenge.image}/>
            </button>
          ))}
        </div>
        <form className="grid gap-3" onSubmit={event => {
          event.preventDefault()
          void submit(puzzle ? String(position) : text)
        }}>
          {puzzle ? (
            <div className="relative flex h-[48px] items-center overflow-hidden rounded-full bg-muted focus-within:ring-2 focus-within:ring-primary">
              <div className="absolute inset-y-0 left-0 bg-primary/15" style={{width:'calc(24px + '+position/distance+' * (100% - 48px))'}}/>
              <div aria-hidden className="absolute grid size-[48px] place-items-center rounded-full bg-primary text-primary-foreground shadow"
                style={{left:'calc('+position/distance+' * (100% - 48px))'}}><ArrowRight size={21}/></div>
              <input ref={slider} aria-label={t('drag')} type="range" min={0} max={distance} value={position}
                disabled={!ready} className="absolute inset-0 h-[48px] w-full cursor-grab appearance-none bg-transparent opacity-0 touch-none [&::-webkit-slider-thumb]:size-[48px] [&::-webkit-slider-thumb]:appearance-none [&::-moz-range-thumb]:size-[48px]"
                onChange={event => setPosition(Number(event.target.value))}
                onPointerUp={event => {
                  const value = Number(event.currentTarget.value)
                  if (value > 0) void submit(String(value))
                }}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void submit(String(position))
                  }
                }}/>
              <span className="pointer-events-none mx-auto text-sm text-muted-foreground">{position ? '' : t('slide')}</span>
            </div>
          ) : (
            <input ref={input} aria-label={t('type')} autoComplete="off" autoCapitalize="characters" spellCheck={false}
              disabled={!ready} maxLength={5} value={text} placeholder={t('type')}
              className="h-[48px] min-w-0 rounded-xl border bg-background px-4 text-base uppercase tracking-widest placeholder:tracking-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              onChange={event => setText(event.target.value.replace(/[^a-z0-9]/gi,''))}/>
          )}
          <Button className="h-[48px] rounded-full" disabled={!ready || (puzzle ? position === 0 : text.length !== 5)}>
            {status === 'sent' && <Check size={18}/>}
            {t(status === 'sending' || status === 'sent' ? status : 'confirm')}
          </Button>
        </form>
        <div role="status" aria-live="polite" className="min-h-5 text-sm">
          {status !== 'ready' && <span className={busy ? 'text-muted-foreground' : 'text-destructive'}>{t(status)}</span>}
        </div>
        <div className="flex items-center justify-between">
          <Button type="button" variant="ghost" disabled={busy} className="h-[48px] rounded-full px-3" onClick={() => void load(challenge?.mode)}>
            <RefreshCw size={16}/>{t('refresh')}
          </Button>
          {challenge?.fallback && <Button type="button" variant="ghost" className="h-[48px] rounded-full px-3 text-primary"
            disabled={busy} onClick={() => void load(puzzle ? 'text' : 'puzzle')}>{t(puzzle ? 'text' : 'puzzle')}</Button>}
        </div>
      </DialogContent>
    </Dialog>
  )
}
