'use client'

import { createContext, useContext, useEffect, useRef, useState, ReactNode, useCallback } from 'react'
import { useRouter, usePathname } from 'next/navigation'
import { apiFetch, attemptRefresh } from '@/lib/api-client'
import { clearTokens, getAccessToken, getRefreshToken } from '@/lib/token-store'
import { getDeviceAuthHeaders } from '@/lib/device-id'
import { InitialPending } from '@/components/InitialPending'
import { getActiveTeamId, setActiveTeamId } from '@/lib/team-store'

interface User {
  id: string
  email: string
  phone?: string | null
  name: string | null
  avatarUrl?: string | null
  onboardingCompleted?: boolean
  role: string
  projectAccessScope?: string
  teamRole?: 'OWNER' | 'ADMIN' | 'MEMBER'
  isPlatformAdmin?: boolean
  teams?: Array<{
    role: 'OWNER' | 'ADMIN' | 'MEMBER'
    team: {
      id: string
      name: string
      slug: string
      avatarUrl: string | null
      status?: string
      createdBy?: { id: string; name: string | null } | null
    }
  }>
}

interface AuthContextType {
  user: User | null
  loading: boolean
  login: () => void
  logout: () => Promise<void>
  isAuthenticated: boolean
  canAccessProtectedContent: boolean
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  login: () => {},
  logout: async () => {},
  isAuthenticated: false,
  canAccessProtectedContent: false,
})

export function useAuth() {
  return useContext(AuthContext)
}

interface AuthProviderProps {
  children: ReactNode
  requireAuth?: boolean
  keepShell?: boolean
}

export function AuthProvider({ children, requireAuth = false, keepShell = false }: AuthProviderProps) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const sessionRequest = useRef({ generation: 0 })
  const router = useRouter()
  const pathname = usePathname()

  // The query string is part of the destination: /sso/authorize carries
  // redirect_uri/state there, so dropping it breaks the round trip after login.
  const currentPathWithSearch = useCallback(() => {
    const search = typeof window === 'undefined' ? '' : window.location.search
    return `${pathname || '/'}${search}`
  }, [pathname])

  const checkAuth = useCallback(async (request: number) => {
    try {
      const response = await apiFetch('/api/auth/session')
      if (request !== sessionRequest.current.generation) return
      if (response.ok) {
        const data = await response.json()
        if (request !== sessionRequest.current.generation) return
        if (data.authenticated && data.user) {
          const teams = Array.isArray(data.user.teams) ? data.user.teams : []
          const storedTeamId = getActiveTeamId()
          const activeTeam = teams.find((item: any) => item.team.id === storedTeamId)
          // Multiple teams with no saved choice must not fall back to the first
          // one: the selection gate below needs to see that the choice is missing.
          const resolvedTeam = activeTeam || (teams.length === 1 ? teams[0] : null)
          if (resolvedTeam?.team?.id) setActiveTeamId(resolvedTeam.team.id)
          const teamRole = resolvedTeam?.role
          setUser({
            ...data.user,
            teams,
            teamRole,
            isPlatformAdmin: Boolean(data.user.isPlatformAdmin),
            avatarUrl: data.user.avatarUrl,
            onboardingCompleted: data.user.onboardingCompleted !== false,
            role: teamRole === 'OWNER' ? 'ADMIN' : teamRole || 'MEMBER',
          })
          return
        }
      }
      // A 5xx from the session service is not a sign-out, and neither is a
      // transport failure. bootstrap re-runs on every navigation, so clearing
      // the identity here bounced active sessions back to /login on a blip.
      if (response.status >= 500) return
      setUser(null)
    } catch (error) {
      return
    } finally {
      if (request === sessionRequest.current.generation) setLoading(false)
    }
  }, [])

  useEffect(() => {
    const current = sessionRequest.current
    const request = ++current.generation
    async function bootstrap() {
      if (!getAccessToken() && getRefreshToken()) await attemptRefresh()
      if (request === current.generation) await checkAuth(request)
    }
    void bootstrap()
    return () => { current.generation++ }
  }, [checkAuth, pathname])

  const isStudio = pathname?.startsWith('/studio')
  const teams = user?.teams ?? []
  const activeTeamId = getActiveTeamId()
  const needsPhone = Boolean(user && isStudio && !user.phone)
  const canEnterTeamOnboarding = pathname === '/studio/team'
    || pathname === '/studio/team/'
    || pathname?.startsWith('/studio/team/join')
    || pathname?.startsWith('/studio/team/invite/')
    || pathname === '/studio/desktop'
  const needsFirstTeam = Boolean(isStudio && teams.length === 0 && !canEnterTeamOnboarding)
  const needsTeamSelection = Boolean(isStudio && teams.length > 1 && !teams.some(item => item.team.id === activeTeamId))
  const canAccessProtectedContent = Boolean(!loading && user && (!requireAuth || !(needsPhone || needsFirstTeam || needsTeamSelection)))

  useEffect(() => {
    if (!requireAuth || loading) return
    if (!user) {
      router.replace(`/login?returnUrl=${encodeURIComponent(currentPathWithSearch())}`)
    } else if (needsPhone) {
      router.replace(`/profile?requirePhone=1&returnUrl=${encodeURIComponent(currentPathWithSearch())}`)
    } else if (needsFirstTeam) {
      router.replace('/studio/team')
    } else if (needsTeamSelection) {
      router.replace(`/select-team?returnUrl=${encodeURIComponent(currentPathWithSearch())}`)
    }
  }, [requireAuth, loading, user, needsPhone, needsFirstTeam, needsTeamSelection, router, currentPathWithSearch])

  async function logout() {
    sessionRequest.current.generation++
    try {
      const refreshToken = getRefreshToken()
      const accessToken = getAccessToken()

      await fetch('/api/auth/logout', { 
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          ...(refreshToken ? { 'X-Refresh-Token': `Bearer ${refreshToken}` } : {}),
          ...getDeviceAuthHeaders(),
        },
        body: JSON.stringify({ refreshToken }),
      })
    } catch (error) {
      // Continue with local logout even if API call fails
    }

    setUser(null)

    // Clear client-side storage (defense in depth)
    try {
      clearTokens()
      setActiveTeamId(null)
      localStorage.removeItem('vitransfer_preferences')
      sessionStorage.clear()
    } catch (storageError) {
      // Storage might not be available in some contexts
    }

    // Hard redirect to clear all React state and cached pages
    window.location.href = '/login'
  }

  function login() {
    router.push(`/login?returnUrl=${encodeURIComponent(currentPathWithSearch())}`)
  }

  if (requireAuth && !canAccessProtectedContent && !keepShell) return <InitialPending />

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        login,
        logout,
        isAuthenticated: !!user,
        canAccessProtectedContent,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}
