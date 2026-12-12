'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '@/lib/api-client'
import type { PhotoLibrary } from '@/lib/photo-library-types'

export async function photoRequest<T>(url: string, shareToken?: string | null, options?: RequestInit): Promise<T> {
  const headers = new Headers(options?.headers)
  if (shareToken) headers.set('X-Share-Token', `Bearer ${shareToken}`)
  const response = await apiFetch(url, { ...options, headers, cache: 'no-store' })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new Error(data?.error || String(response.status))
  return data as T
}

export function photoMutation(method: string, data?: unknown): RequestInit {
  return { method, ...(data === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }) }
}

export function usePhotoLibrary(projectId: string, shareToken?: string | null) {
  const [library, setLibrary] = useState<PhotoLibrary | null>(null)
  const [error, setError] = useState('')
  const endpoint = `/api/projects/${projectId}`
  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const [result, albums] = await Promise.all([
        photoRequest<Omit<PhotoLibrary, 'albums'>>(`${endpoint}/photos`, shareToken, { signal }),
        photoRequest<Pick<PhotoLibrary, 'albums'>>(`${endpoint}/photo-albums`, shareToken, { signal }),
      ])
      if (!signal?.aborted) {
        setLibrary({ ...result, albums: albums.albums })
        setError('')
      }
    } catch (error) {
      if (!signal?.aborted) setError(error instanceof Error ? error.message : '')
    }
  }, [endpoint, shareToken])
  const processing = Boolean(library?.photos.some(photo => photo.status === 'PROCESSING'))
  useEffect(() => {
    const controller = new AbortController()
    void refresh(controller.signal)
    return () => controller.abort()
  }, [refresh])
  useEffect(() => {
    if (!processing) return
    const controller = new AbortController()
    const timer = window.setInterval(() => void refresh(controller.signal), 2500)
    return () => { window.clearInterval(timer); controller.abort() }
  }, [processing, refresh])
  return { library, error, refresh }
}

export async function downloadPhotoZip(projectId: string, data: {
  scope: 'selection' | 'album' | 'project'
  photoIds?: string[]
  albumId?: string
  includeAssets?: boolean
}, shareToken?: string | null) {
  const { url } = await photoRequest<{ url: string }>(`/api/projects/${projectId}/photos/download-zip-token`, shareToken, photoMutation('POST', data))
  window.location.assign(url)
}

export async function uploadPhotoAsset(photoId: string, file: File, client: boolean, shareToken?: string | null) {
  const route = `/api/photos/${photoId}/${client ? 'client-assets' : 'assets'}`
  const { assetId, uploadUrl, multipart, contentType } = await photoRequest<{
    assetId: string; uploadUrl?: string | null; contentType: string;
    multipart?: { partSize: number; parts: { number: number; url: string }[] }
  }>(
    route, shareToken, photoMutation('POST', { fileName: file.name, fileSize: file.size }),
  )
  const assetUrl = `${route}?assetId=${encodeURIComponent(assetId)}`
  try {
    if (multipart) {
      const completed: { PartNumber: number; ETag: string }[] = []
      for (let offset = 0; offset < multipart.parts.length; offset += 3) {
        const parts = multipart.parts.slice(offset, offset + 3)
        const outcomes = await Promise.allSettled(parts.map(async part => {
          const body = file.slice((part.number - 1) * multipart.partSize, part.number * multipart.partSize)
          const response = await fetch(part.url, { method: 'PUT', body })
          const ETag = response.headers.get('ETag')
          if (!response.ok || !ETag) throw new Error(String(response.status))
          return { PartNumber: part.number, ETag }
        }))
        for (const outcome of outcomes) {
          if (outcome.status === 'rejected') throw outcome.reason
          completed.push(outcome.value)
        }
      }
      await photoRequest(assetUrl, shareToken, photoMutation('PATCH', completed))
      return assetId
    }
    if (uploadUrl) {
      const response = await fetch(uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': contentType } })
      if (!response.ok) throw new Error(String(response.status))
    }
    await photoRequest(assetUrl, shareToken, uploadUrl ? photoMutation('PATCH') : {
      method: 'PUT', headers: { 'Content-Type': contentType }, body: file,
    })
    return assetId
  } catch (error) {
    void photoRequest(assetUrl, shareToken, photoMutation('DELETE')).catch(() => {})
    throw error
  }
}
