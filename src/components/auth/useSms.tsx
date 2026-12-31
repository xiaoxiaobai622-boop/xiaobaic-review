'use client'

import { useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import type { SmsTarget } from './SmsDialog'

const SmsDialog = dynamic(() => import('./SmsDialog'), { ssr: false })

export function useSms() {
  const [target, setTarget] = useState<SmsTarget | null>(null)
  const origin = useRef<HTMLElement | null>(null)
  const successField = useRef('')
  const restore = useRef(false)
  const pending = useRef<((value: boolean) => void) | null>(null)
  useEffect(() => () => {
    pending.current?.(false)
    pending.current = null
  }, [])
  // Wait for the parent to re-enable its trigger or mount the next form step.
  useEffect(() => {
    if (target || !restore.current) return
    const frame = requestAnimationFrame(() => {
      const field = successField.current && document.getElementById(successField.current)
      const element = field || origin.current
      if (element?.isConnected && !element.matches(':disabled')) element.focus({preventScroll:true})
      restore.current = false
      origin.current = null
    })
    return () => cancelAnimationFrame(frame)
  }, [target])

  function send(target: SmsTarget, codeField: string) {
    if (pending.current) return Promise.resolve(false)
    origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    successField.current = codeField
    restore.current = false
    setTarget(target)
    return new Promise<boolean>(resolve => { pending.current = resolve })
  }
  function finish(success: boolean) {
    restore.current = true
    if (!success) successField.current = ''
    pending.current?.(success)
    pending.current = null
    setTarget(null)
  }
  return {
    send,
    active: !!target,
    dialog: target ? <SmsDialog target={target} finish={finish} /> : null,
  }
}
