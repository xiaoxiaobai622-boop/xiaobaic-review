'use client'

import { writePreference } from '@/lib/optional-preferences'
import { useEffect, useRef } from 'react'
import { apiFetch } from '@/lib/api-client'
import { getAccessToken, getRefreshToken } from '@/lib/token-store'
import { getActiveTeamId } from '@/lib/team-store'
import { logError } from '@/lib/logging'
import { useAuth } from './AuthProvider'

const LAST_ACTIVITY_KEY = 'vitransfer_admin_last_activity'
const WRITE_INTERVAL = 30 * 1000
const HEARTBEAT_INTERVAL = 5 * 60 * 1000
const RETRY_INTERVAL = 30 * 1000

function writeNow() {
  if (typeof window === 'undefined') return
  writePreference(LAST_ACTIVITY_KEY, String(Date.now()))
}

const activityEvents = ['mousedown', 'mousemove', 'keypress', 'scroll', 'touchstart', 'click']

function listenForActivity(listener: () => void) {
  for (const event of activityEvents) document.addEventListener(event, listener, { passive: true, capture: true })
  window.addEventListener('focus', listener)
  window.addEventListener('pageshow', listener)
  document.addEventListener('visibilitychange', listener)
  return () => {
    for (const event of activityEvents) document.removeEventListener(event, listener, true)
    window.removeEventListener('focus', listener)
    window.removeEventListener('pageshow', listener)
    document.removeEventListener('visibilitychange', listener)
  }
}

// The global inactivity clock also runs outside the studio.
export default function GlobalActivityTracker() {
  useEffect(() => {
    let lastWrite = 0
    const recordActivity = () => {
      const now = Date.now()
      if (now - lastWrite < WRITE_INTERVAL) return
      lastWrite = now
      writeNow()
    }
    recordActivity()
    return listenForActivity(recordActivity)
  }, [])
  return null
}

// The studio shell mounts inside AuthProvider. Wait for session bootstrap and
// explicit team selection before sending a request with the current bearer.
export function StudioHeartbeat() {
  const { user, canAccessProtectedContent } = useAuth()
  const userId = user?.id
  const teamId = getActiveTeamId()
  const ready = canAccessProtectedContent && !!user?.phone &&
    user.teams?.some(({ team }) => team.id === teamId && team.status === 'ACTIVE')
  const sent = useRef(new Map<string, number>())
  const pending = useRef(new Set<string>())

  useEffect(() => {
    if (!ready || !userId || !teamId) return
    const key = userId + ':' + teamId
    let retry: number | undefined
    let stopped = false
    const send = async () => {
      if (stopped || document.visibilityState === 'hidden' || getActiveTeamId() !== teamId ||
          !getAccessToken() || !getRefreshToken() || pending.current.has(key)) return
      if (Date.now() - (sent.current.get(key) ?? 0) < HEARTBEAT_INTERVAL) return

      pending.current.add(key)
      try {
        const response = await apiFetch('/api/studio/heartbeat', {
          method: 'POST', cache: 'no-store', headers: { 'X-Team-Id': teamId },
        })
        if (response.ok) {
          sent.current.set(key, Date.now())
          return
        }
        logError('[Studio] Heartbeat failed', response.status)
        if (response.status < 500 && response.status !== 429) return
      } catch {
        // apiFetch already logs transport errors.
      } finally {
        pending.current.delete(key)
      }
      if (!stopped) retry = window.setTimeout(() => {
        retry = undefined
        void send()
      }, RETRY_INTERVAL)
    }

    const onActivity = () => {
      if (retry === undefined) void send()
    }
    const stop = listenForActivity(onActivity)
    const timer = window.setInterval(onActivity, HEARTBEAT_INTERVAL)
    onActivity()
    return () => {
      stopped = true
      stop()
      window.clearInterval(timer)
      window.clearTimeout(retry)
    }
  }, [ready, teamId, userId])
  return null
}
