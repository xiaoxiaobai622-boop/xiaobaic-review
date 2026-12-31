'use client'

import { useEffect, useRef, useState } from 'react'
import { Camera, RotateCcw } from 'lucide-react'
import { apiFetch } from '@/lib/api-client'
import { TEAM_AVATAR_CHANGED, TEAM_AVATAR_TYPES, teamAvatarError, type TeamAvatarChange } from '@/lib/team-avatar'
import { Button } from '@/components/ui/button'
import { ActionFeedback, useActionFeedback } from '@/components/ActionFeedback'
import { InitialsAvatar } from '@/components/InitialsAvatar'
import styles from './TeamAdmin.module.css'

type Props = {
  team: { id: string; name: string; avatarUrl: string | null }
  editable: boolean
  onChange: (avatarUrl: string | null) => void
}

const touch = '[@media(any-pointer:coarse)]:min-h-[48px] max-sm:min-h-[48px]'

export default function TeamAvatarField({ team, editable, onChange }: Props) {
  const picker = useRef<HTMLInputElement>(null)
  const [selection, setSelection] = useState<File | 'reset' | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const { feedback, show, clear } = useActionFeedback()

  useEffect(() => {
    if (!selection || selection === 'reset') return
    const url = URL.createObjectURL(selection)
    const image = new Image()
    image.onload = () => setPreview(url)
    image.onerror = () => {
      setSelection(null)
      show('error', '无法读取这张图片，请重新选择。')
    }
    image.src = url
    return () => {
      image.onload = image.onerror = null
      URL.revokeObjectURL(url)
    }
  }, [selection, show])

  function choose(file: File | 'reset' | null) {
    clear()
    setPreview(null)
    if (file && file !== 'reset') {
      const problem = teamAvatarError(file.type, file.size)
      if (problem) {
        setSelection(null)
        show('error', problem)
        return
      }
    }
    setSelection(file)
  }

  async function save() {
    if (!editable || !selection || saving || (selection !== 'reset' && !preview)) return
    setSaving(true)
    clear()
    try {
      const response = await apiFetch(`/api/teams/${team.id}/avatar`, selection === 'reset'
        ? { method: 'DELETE' }
        : { method: 'POST', body: selection, headers: { 'Content-Type': selection.type } })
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
            src={resetting ? null : (editable && preview) || team.avatarUrl}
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
                {selection ? (
                  <>
                    <Button type="button" className={touch} disabled={saving || (!resetting && !preview)} onClick={save}>
                      {saving ? '保存中…' : resetting ? '确认恢复' : '保存头像'}
                    </Button>
                    <Button type="button" className={touch} variant="outline" disabled={saving} onClick={() => choose(null)}>取消</Button>
                  </>
                ) : (
                  <>
                    <Button type="button" variant="outline" className={touch} onClick={() => picker.current?.click()}>
                      <Camera className="size-4" aria-hidden="true" />更换头像
                    </Button>
                    {team.avatarUrl && (
                      <Button type="button" variant="ghost" className={touch} onClick={() => choose('reset')}>
                        <RotateCcw className="size-4" aria-hidden="true" />恢复默认
                      </Button>
                    )}
                  </>
                )}
              </div>
              <p className={styles.caption}>
                {resetting ? '恢复后将显示团队名称的首字。' : selection
                  ? '请确认裁切效果，保存后团队成员和分享访客都能看到。'
                  : '支持 JPG、PNG、WebP，最大 5 MB。建议使用方形图片。'}
              </p>
            </div>
          )}
        </div>
        <ActionFeedback className="mt-2" feedback={feedback} onDismiss={clear} />
      </div>
    </div>
  )
}
