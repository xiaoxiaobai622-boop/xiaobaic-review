export const TEAM_AVATAR_LIMIT = 5 * 1024 * 1024
export const TEAM_AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp']
export const TEAM_AVATAR_CHANGED = 'team-avatar-changed'
export type TeamAvatarChange = { teamId: string; avatarUrl: string | null }

export function teamAvatarError(type: string, size: number) {
  if (!TEAM_AVATAR_TYPES.includes(type)) return '请选择 JPG、PNG 或 WebP 图片。'
  if (!size || size > TEAM_AVATAR_LIMIT) return '请选择不超过 5 MB 的非空图片。'
  return null
}
