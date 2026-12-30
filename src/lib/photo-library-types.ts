import type { VideoReviewStatus } from './video-review-status'

export type PhotoRecord = {
  id: string
  albumId: string | null
  name: string
  version: number
  versionLabel: string
  status: 'UPLOADING' | 'PROCESSING' | 'READY' | 'ERROR' | 'ROLLED_BACK'
  fileName: string
  fileSize: string
  fileType: string
  width: number | null
  height: number | null
  uploadedByName: string | null
  createdAt: string
  updatedAt: string
  isLatestReadyVersion: boolean
  hasThumbnail: boolean
  hasPreview: boolean
  approved: boolean
  reviewStatus: VideoReviewStatus | null
  processingError: string | null
  commentCount: number
  assetCount: number
}

export type PhotoAlbumRecord = {
  id: string
  name: string
  photoCount: number
  coverPhotoIds: string[]
}

export type PhotoLibrary = {
  albums: PhotoAlbumRecord[]
  photos: PhotoRecord[]
  contentToken: string
  scope: { scopeType: string; scopeId: string | null }
  canUseInternalComments?: boolean
  canDownload: boolean
  canComment: boolean
  canApprove: boolean
  canAttach: boolean
  restrictCommentsToLatestVersion: boolean
  groupCount: number
}

export function photoContentUrl(contentToken: string, photoId: string, variant: 'thumb' | 'preview' | 'download', assetId?: string) {
  const params = new URLSearchParams({ photoId })
  if (variant === 'download') params.set('download', 'true')
  else params.set('variant', variant)
  if (assetId) params.set('assetId', assetId)
  return `/api/content/photo/${encodeURIComponent(contentToken)}?${params}`
}

export function groupPhotos(photos: PhotoRecord[]) {
  const groups = new Map<string, PhotoRecord[]>()
  for (const photo of photos) {
    const group = groups.get(photo.name)
    if (group) group.push(photo)
    else groups.set(photo.name, [photo])
  }
  for (const versions of groups.values()) versions.sort((a, b) => b.version - a.version)
  return groups
}

export function currentPhoto(versions: PhotoRecord[]) {
  return versions.find(photo => photo.status === 'READY') ?? versions.find(photo => photo.status !== 'ROLLED_BACK')
}
