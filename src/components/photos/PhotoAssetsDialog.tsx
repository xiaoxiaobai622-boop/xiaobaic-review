'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Download, File, Loader2, Trash2, Upload } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SharedHover } from '@/components/ui/SharedHover'
import { useRetainedValue } from '@/hooks/usePresence'
import { downloadPhotoZip, photoMutation, photoRequest, uploadPhotoAsset } from '@/hooks/usePhotoLibrary'
import { photoContentUrl, type PhotoRecord } from '@/lib/photo-library-types'
import { formatFileSize } from '@/lib/utils'
import { appConfirm } from '@/components/AppDialogProvider'

type Asset = { id: string; fileName: string; originalFileName: string | null; fileSize: string; category: string | null }

export default function PhotoAssetsDialog({ photo, onClose, projectId, token, shareToken, editable, canDownload, onChange }: {
  photo: PhotoRecord | null
  onClose: () => void
  projectId: string
  token: string
  shareToken?: string | null
  editable: boolean
  canDownload: boolean
  onChange: () => void
}) {
  const t = useTranslations('photoReview')
  const retained = useRetainedValue(photo, 150).value
  const input = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement>(null)
  const [assets, setAssets] = useState<Asset[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const route = retained ? `/api/photos/${retained.id}/assets` : ''
  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!route) return
    try {
      const data = await photoRequest<{ assets: Asset[] }>(route, shareToken, { signal })
      setAssets(data.assets)
      setError('')
    } catch (error) {
      if (!signal?.aborted) setError(error instanceof Error ? error.message : t('operationFailed'))
    }
  }, [route, shareToken, t])
  useEffect(() => {
    if (!photo?.id) return
    const controller = new AbortController()
    void refresh(controller.signal)
    return () => controller.abort()
  }, [photo?.id, refresh])

  async function upload(files: File[]) {
    if (!photo) return
    setBusy(true)
    setError('')
    try {
      for (const file of files) await uploadPhotoAsset(photo.id, file, false, shareToken)
      await refresh()
      onChange()
    } catch (error) { setError(error instanceof Error ? error.message : t('operationFailed')) }
    finally { setBusy(false) }
  }

  return <Dialog open={!!photo} onOpenChange={open => {
    if (open) return
    const focused = document.activeElement
    // Clear focus before Radix retains the closed dialog. It restores the opener on unmount.
    if (focused instanceof HTMLElement && dialog.current?.contains(focused)) focused.blur()
    onClose()
  }}>
    <DialogContent ref={dialog} className="max-w-lg" aria-describedby={undefined} aria-hidden={!photo || undefined} inert={!photo}
      onOpenAutoFocus={() => {
        opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      }}
      onCloseAutoFocus={event => {
        if (!opener.current?.isConnected || opener.current.closest('[inert]')) return
        event.preventDefault()
        opener.current.focus({ preventScroll: true })
      }}>
      <DialogHeader><DialogTitle>{t('assets')}{retained ? ` · ${retained.versionLabel}` : ''}</DialogTitle></DialogHeader>
      {retained && <div className="space-y-3">
        <p className="truncate text-sm text-muted-foreground" title={retained.fileName}>{retained.fileName}</p>
        <div className="max-h-[46vh] space-y-1 overflow-auto">
          {assets.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">{t('noAssets')}</p>}
          {assets.map(asset => <div key={asset.id} className="flex items-center gap-3 rounded-md border border-border px-3 py-2">
            <File className="h-4 w-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1"><p className="truncate text-sm">{asset.originalFileName || asset.fileName}</p><p className="text-xs text-muted-foreground">{formatFileSize(Number(asset.fileSize))}</p></div>
            <SharedHover className="flex gap-1">
              {canDownload && <Button asChild size="icon" variant="ghost" data-dialog-icon="" className="hover:bg-transparent">
                <a data-hover-item="" href={photoContentUrl(token, retained.id, 'download', asset.id)} title={t('downloadAsset')} aria-label={t('downloadAsset')}><Download className="h-4 w-4" /></a>
              </Button>}
              {editable && <Button size="icon" variant="ghost" data-hover-item="" data-dialog-icon="" className="hover:bg-transparent" title={t('deleteAsset')} aria-label={t('deleteAsset')} onClick={async () => {
                if (!await appConfirm(t('deleteAssetConfirm'))) return
                try {
                  await photoRequest(`${route}?assetId=${encodeURIComponent(asset.id)}`, shareToken, photoMutation('DELETE'))
                  await refresh()
                  onChange()
                } catch (error) { setError(error instanceof Error ? error.message : t('operationFailed')) }
              }}><Trash2 className="h-4 w-4" /></Button>}
            </SharedHover>
          </div>)}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div data-dialog-actions="" className="flex flex-wrap justify-end gap-2 max-sm:flex-col max-sm:items-stretch">
          {editable && <><input ref={input} type="file" multiple hidden onChange={event => {
            const files = Array.from(event.currentTarget.files ?? [])
            event.currentTarget.value = ''
            void upload(files)
          }} /><Button variant="outline" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 motion-safe:animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}{t('uploadAssets')}
          </Button></>}
          {canDownload && <Button onClick={() => void downloadPhotoZip(projectId, {
            scope: 'selection', photoIds: [retained.id], includeAssets: true,
          }, shareToken).catch(error => setError(error.message))}><Download className="mr-2 h-4 w-4" />{t('downloadWithAssets')}</Button>}
        </div>
      </div>}
    </DialogContent>
  </Dialog>
}
