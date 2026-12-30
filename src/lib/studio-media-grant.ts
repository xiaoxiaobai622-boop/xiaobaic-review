import type { AuthUser } from './auth'
import { getProjectAccessContext } from './project-authorization'
import { canProject, type ProjectAction } from './project-policy'
import { isAdminSessionRevoked, registeredAdminUserId } from './studio-session-registry'

export type StudioMediaGrant = {
  studioUserId?: string
  sessionId?: string
}

export function studioMediaIdentity(user: Pick<AuthUser, 'id' | 'sessionId'>) {
  return {
    studioUserId: user.id,
    sessionId: user.sessionId ? `admin:${user.sessionId}` : `member:${user.id}`,
  }
}

// Only server-issued identity fields are accepted. Download navigations and media
// elements may have no auth header. An unrelated browser session must not replace
// the person who obtained the URL. Never cache a positive membership decision.
export async function currentStudioMediaGrant(
  grant: StudioMediaGrant,
  projectId: string,
  action: ProjectAction,
): Promise<boolean> {
  if (!projectId || !grant.sessionId) return false
  let userId = grant.studioUserId
  if (grant.sessionId.startsWith('admin:')) {
    const id = grant.sessionId.slice(6)
    if (!id || await isAdminSessionRevoked(id)) return false
    // Older links can be honored only if their original session identifies a
    // user. Legacy project-only ZIP grants have no such binding and must reissue.
    if (!userId) userId = await registeredAdminUserId(id)
  } else if (!userId || grant.sessionId !== `member:${userId}`) {
    return false
  }
  if (!userId) return false
  const access = await getProjectAccessContext(userId, projectId)
  return !!access && canProject(access.role, action)
}
