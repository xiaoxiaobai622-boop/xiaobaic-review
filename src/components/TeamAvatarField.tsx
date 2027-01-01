'use client'

import { useEffect, useRef, useState } from 'react'
import { Camera, RotateCcw, Scaling } from 'lucide-react'
import { apiFetch } from '@/lib/api-client'
import { TEAM_AVATAR_CHANGED, TEAM_AVATAR_TYPES, teamAvatarError, type TeamAvatarChange } from '@/lib/team-avatar'
import { Button } from '@/components/ui/button'
import { ActionFeedback, useActionFeedback } from '@/components/ActionFeedback'
import { InitialsAvatar } from '@/components/InitialsAvatar'
import TeamAvatarCropDialog from './TeamAvatarCropDialog'
import styles from './TeamAdmin.module.css'

type Props = {
  team: { id: string; name: string; avatarUrl: string | null }
  editable: boolean
  onChange: (avatarUrl: string | null) => void
}

type Selection = File | 'current' | 'reset' | null

function exportAvatar(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob)
      else reject(new Error('无法生成头像，请重试。'))
    }, 'image/png')
  })
}

const touch = '[@media(any-pointer:coarse)]:min-h-[48px] max-sm:min-h-[48px] max-sm:px-2 max-sm:[&_svg]:hidden'

export default function TeamAvatarField({ team, editable, onChange }: Props) {
  const opener = useRef<HTMLButtonElement | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const [selection, setSelection] = useState<Selection>(null)
  const [preview, setPreview] = useState<HTMLImageElement | null>(null)
  const [saving, setSaving] = useState(false)
  const { feedback, show, clear } = useActionFeedback()

  useEffect(() => {
    if (!editable || !selection || selection === 'reset') return
    const url = selection === 'current' ? team.avatarUrl : URL.createObjectURL(selection)
    if (!url) return
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.onload = () => {
      if (image.naturalWidth * image.naturalHeight > 32_000_000) {
        setSelection(null)
        show('error', '图片分辨率过高，请选择较小的图片。')
        return
      }
      setPreview(image)
    }
    image.onerror = () => {
      setSelection(null)
      show('error', '无法读取这张图片，请重新选择。')
    }
    image.src = url
    return () => {
      image.onload = image.onerror = null
      if (selection !== 'current') URL.revokeObjectURL(url)
    }
  }, [editable, selection, show, team.avatarUrl])

  function choose(file: Selection) {
    clear()
    setPreview(null)
    if (file instanceof File) {
      const problem = teamAvatarError(file.type, file.size)
      if (problem) {
        setSelection(null)
        show('error', problem)
        return
      }
    }
    setSelection(file)
  }

  async function save(canvas?: HTMLCanvasElement) {
    if (!editable || !selection || saving || (selection !== 'reset' && (!preview || !canvas))) return
    setSaving(true)
    clear()
    try {
      const body = canvas ? await exportAvatar(canvas) : null
      const response = await apiFetch(`/api/teams/${team.id}/avatar`, !body
        ? { method: 'DELETE' }
        : { method: 'POST', body, headers: { 'Content-Type': body.type } })
      const result = await response.json().catch(() => null)
      if (!response.ok || !(result?.avatarUrl === null || typeof result?.avatarUrl === 'string')) {
        throw new Error(result?.error || '保存头像失败，请稍后重试。')
      }
      onChange(result.avatarUrl)
      window.dispatchEvent(new CustomEvent<TeamAvatarChange>(TEAM_AVATAR_CHANGED, {
        detail: { teamId: team.id, avatarUrl: result.avatarUrl },
      }))
      setSelection(null)
      setPreview(null)
      show('success', selection === 'reset' ? '已恢复默认头像' : '团队头像已更新')
    } catch (reason) {
      show('error', reason instanceof Error ? reason.message : '保存失败，请稍后重试。')
    } finally {
      setSaving(false)
    }
  }

  const resetting = editable && selection === 'reset'
  return (
    <div className={styles.fieldRow} style={{ alignItems: 'center' }}>
      <span>团队头像</span>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <InitialsAvatar
            name={team.name}
            src={resetting ? null : team.avatarUrl}
            className="size-16 shrink-0 text-xl"
            isInternal
          />
          {editable && (
            <div className="min-w-0">
              <input
                ref={picker}
                type="file"
                hidden
                aria-label="选择团队头像"
                accept={TEAM_AVATAR_TYPES.join(',')}
                onChange={event => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file) choose(file)
                }}
              />
              <div className="flex flex-wrap items-center gap-2">
                {resetting ? (
                  <>
                    <Button type="button" className={touch} disabled={saving} onClick={() => save()}>
                      {saving ? '保存中…' : '确认恢复'}
                    </Button>
                    <Button type="button" className={touch} variant="outline" disabled={saving} onClick={() => choose(null)}>取消</Button>
                  </>
                ) : (
                  <>
                    <Button type="button" variant="outline" className={touch} disabled={!!selection} onClick={event => {
                      opener.current = event.currentTarget
                      picker.current?.click()
                    }}>
                      <Camera className="size-4" aria-hidden="true" />更换头像
                    </Button>
                    {team.avatarUrl && (
                      <>
                        <Button type="button" variant="outline" className={touch} disabled={!!selection} onClick={event => {
                          opener.current = event.currentTarget
                          choose('current')
                        }}>
                          <Scaling className="size-4" aria-hidden="true" />调整大小
                        </Button>
                        <Button type="button" variant="ghost" className={touch} disabled={!!selection} onClick={() => choose('reset')}>
                          <RotateCcw className="size-4" aria-hidden="true" />恢复默认
                        </Button>
                      </>
                    )}
                  </>
                )}
              </div>
              <p className={styles.caption}>
                {resetting ? '恢复后将显示团队名称的首字。' : selection && !preview
                  ? '正在读取图片…'
                  : '支持 JPG、PNG、WebP，最大 5 MB。'}
              </p>
            </div>
          )}
        </div>
        {!preview && <ActionFeedback className="mt-2" feedback={feedback} onDismiss={clear} />}
        {editable && (
          <TeamAvatarCropDialog
            name={team.name}
            image={preview}
            saving={saving}
            error={feedback?.kind === 'error' ? feedback.text : undefined}
            onClose={() => choose(null)}
            onRestoreFocus={() => opener.current?.focus({ preventScroll: true })}
            onSave={save}
          />
        )}
      </div>
    </div>
  )
}
