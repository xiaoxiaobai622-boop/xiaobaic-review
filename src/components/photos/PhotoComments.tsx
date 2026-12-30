'use client'

import { openEnterpriseSupport } from '@/lib/enterprise-support'
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { Check, Globe, MessageSquare, Paperclip, Pencil, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SharedHover } from '@/components/ui/SharedHover'
import CommentInput from '@/components/CommentInput'
import { photoMutation, photoRequest, uploadPhotoAsset } from '@/hooks/usePhotoLibrary'
import { photoContentUrl, type PhotoRecord } from '@/lib/photo-library-types'
import ReviewDiscussionToggle from '@/components/review/ReviewDiscussionToggle'
import ReviewCommentComposer from '@/components/review/ReviewCommentComposer'
import ReviewPanelTabs, { type ReviewPanelTab } from '@/components/review/ReviewPanelTabs'
import type { AnnotationData, Shape } from '@/types/annotations'
import { appConfirm } from '@/components/AppDialogProvider'

type Comment = {
  id: string
  photoId: string
  photoVersion: number
  content: string
  authorName?: string
  visibility: 'PUBLIC' | 'INTERNAL'
  createdAt: string
  resolved: boolean
  canDelete: boolean
  annotations?: AnnotationData
  assets?: { id: string; fileName: string; originalFileName?: string }[]
  replies?: Comment[]
}

export default function PhotoComments({ projectId, photo, token, shareToken, byGroup, canComment, canAttach, canDownload, internal,
  canUseInternalComments = true, onInternalCommentRestricted,
  draft, onDraft, onFocus, onChange, onRequireLogin, latestRestricted, reviewPanel }: {
  projectId: string
  photo: PhotoRecord
  token: string
  shareToken?: string | null
  byGroup?: boolean
  canComment: boolean
  canAttach: boolean
  canDownload: boolean
  internal: boolean
  canUseInternalComments?: boolean
  onInternalCommentRestricted?: () => void
  draft: Shape[]
  onDraft: (shapes: Shape[]) => void
  onFocus: (id: string, shapes: Shape[]) => void
  onChange: () => void
  onRequireLogin?: () => void
  latestRestricted?: boolean
  reviewPanel?: { info: ReactNode; showComposer: boolean }
}) {
  const t = useTranslations('photoReview')
  const discussionCopy = useTranslations('comments')
  const [mobileCollapsed, setMobileCollapsed] = useState(true)
  const [tab, setTab] = useState<ReviewPanelTab>('discussion')
  const tabId = useId()
  const [items, setItems] = useState<Comment[]>([])
  const [text, setText] = useState('')
  const [reply, setReply] = useState<Comment | null>(null)
  const [visibility, setVisibility] = useState<'PUBLIC' | 'INTERNAL'>('PUBLIC')
  const [mentions, setMentions] = useState<string[]>([])
  const [roster, setRoster] = useState<{ id: string; name: string }[]>([])
  const [attachments, setAttachments] = useState<{ id: string; name: string }[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const anchorId = photo.id
  const url = `/api/comments?projectId=${encodeURIComponent(projectId)}&photoId=${encodeURIComponent(anchorId)}&group=${Boolean(byGroup)}`
  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!canComment) return
    try {
      setItems(await photoRequest<Comment[]>(url, shareToken, { signal }))
    } catch (error) {
      if (!signal?.aborted) setError(error instanceof Error ? error.message : t('operationFailed'))
    }
  }, [canComment, shareToken, t, url])
  useEffect(() => {
    const controller = new AbortController()
    void refresh(controller.signal)
    return () => controller.abort()
  }, [refresh])
  useEffect(() => {
    if (!internal) return
    const controller = new AbortController()
    void photoRequest<{ members: { id: string; name: string | null; email: string }[] }>(`/api/projects/${projectId}/members`, null, { signal: controller.signal })
      .then(data => setRoster(data.members.map(member => ({ id: member.id, name: member.name || member.email })))).catch(() => {})
    return () => controller.abort()
  }, [internal, projectId])

  async function submit() {
    if (!text.trim() || busy) return
    if (onRequireLogin) { onRequireLogin(); return }
    setBusy(true)
    setError('')
    try {
      await photoRequest('/api/comments', shareToken, photoMutation('POST', {
        projectId, photoId: reply?.photoId ?? photo.id, content: text, parentId: reply?.id,
        visibility, annotations: !reply && draft.length ? { version: 1, shapes: draft } : null,
        mentionedUserIds: mentions, assetIds: attachments.map(asset => asset.id),
      }))
      setText(''); setAttachments([]); setReply(null); setMentions([]); onDraft([])
      await refresh()
      onChange()
    } catch (error) { setError(error instanceof Error ? error.message : t('operationFailed')) }
    finally { setBusy(false) }
  }

  async function act(comment: Comment, action: 'PATCH' | 'DELETE') {
    if (action === 'DELETE' && !await appConfirm(t('deleteCommentConfirm'))) return
    try {
      await photoRequest(`/api/comments/${comment.id}`, shareToken, photoMutation(action, action === 'PATCH' ? { resolved: !comment.resolved } : undefined))
      await refresh()
      onChange()
    } catch (error) { setError(error instanceof Error ? error.message : t('operationFailed')) }
  }

  function renderComment(comment: Comment, isReply = false) {
    const readOnly = !canUseInternalComments && comment.visibility === 'INTERNAL'
    return <article key={comment.id} className={`min-w-0 border-b border-border/70 py-3 ${isReply ? 'ml-3 pl-3 border-l' : ''}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className="font-semibold">{comment.authorName || t('reviewer')}</span>
        <button type="button" className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 tabular-nums hover:bg-accent" onClick={() => onFocus(comment.photoId, comment.annotations?.shapes ?? [])}>
          {comment.annotations?.shapes.length ? <Pencil className="h-3 w-3" /> : null}v{comment.photoVersion}
        </button>
        {internal && <span className="inline-flex items-center gap-1 text-muted-foreground">{comment.visibility === 'PUBLIC' && <Globe className="h-3 w-3" />}{t(comment.visibility === 'INTERNAL' ? 'internal' : 'public')}</span>}
        <time className="text-muted-foreground" dateTime={comment.createdAt}>{new Date(comment.createdAt).toLocaleDateString()}</time>
      </div>
      <div className="photo-comment-content mt-1.5 break-words text-sm leading-relaxed [overflow-wrap:anywhere]" dangerouslySetInnerHTML={{ __html: comment.content }} />
      {canDownload && comment.assets?.map(asset => <a className="mt-1 flex items-center gap-1 truncate text-xs underline" key={asset.id} href={photoContentUrl(token, comment.photoId, 'download', asset.id)}><Paperclip className="h-3 w-3 shrink-0" />{asset.originalFileName || asset.fileName}</a>)}
      <SharedHover className="mt-1 flex flex-wrap items-center gap-1">
        {!readOnly && canComment && !isReply && <Button size="sm" variant="ghost" data-hover-item="" className="h-7 px-2 text-xs hover:bg-transparent" onClick={() => {
          setAttachments([])
          setReply(comment)
          onFocus(comment.photoId, comment.annotations?.shapes ?? [])
        }}><MessageSquare className="mr-1 h-3 w-3" />{t('reply')}</Button>}
        {!readOnly && canComment && <Button size="icon" variant={comment.resolved ? 'secondary' : 'ghost'} data-hover-item="" className="h-7 w-7 hover:bg-transparent" aria-label={t(comment.resolved ? 'reopen' : 'resolve')} title={t(comment.resolved ? 'reopen' : 'resolve')} onClick={() => void act(comment, 'PATCH')}><Check className="h-3.5 w-3.5" /></Button>}
        {!readOnly && comment.canDelete && <Button size="icon" variant="ghost" data-hover-item="" className="h-7 w-7 hover:bg-transparent" aria-label={t('deleteComment')} title={t('deleteComment')} onClick={() => void act(comment, 'DELETE')}><Trash2 className="h-3.5 w-3.5" /></Button>}
      </SharedHover>
      {comment.replies?.map(item => renderComment(item, true))}
    </article>
  }

  const attachmentAction = canAttach && !latestRestricted ? <>
    <input type="file" hidden ref={fileInput} onChange={async event => {
      const file = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (!file) return
      setBusy(true); setError('')
      try {
        const id = await uploadPhotoAsset(reply?.photoId ?? photo.id, file, true, shareToken)
        setAttachments(previous => [...previous, { id, name: file.name }])
      } catch (error) { setError(error instanceof Error ? error.message : t('operationFailed')) }
      finally { setBusy(false) }
    }} />
    <Button type="button" variant="ghost" size="icon" data-hover-item="" className="h-8 w-8 shrink-0 text-muted-foreground hover:bg-transparent"
      aria-label={t('attach')} title={t('attach')} disabled={busy || photo.status !== 'READY'}
      onClick={() => onRequireLogin ? onRequireLogin() : fileInput.current?.click()}><Paperclip size={16} aria-hidden="true" /></Button>
  </> : null

  const composer = canComment && <div className={reviewPanel ? undefined : 'border-t border-border px-2 py-2'}>
    {reply && <div className="mb-1 flex items-center gap-2 px-1 text-xs text-muted-foreground">{t('replyTo', { name: reply.authorName || t('reviewer') })}
      <button type="button" className="rounded p-1 hover:bg-muted" onClick={() => { setReply(null); setAttachments([]) }} aria-label={t('close')}><X className="h-3 w-3" /></button></div>}
    {draft.length > 0 && !reply && <p className="px-1 py-1 text-xs text-muted-foreground">{t('drawingAttached')}</p>}
    {attachments.length > 0 && <div className="flex flex-wrap items-center gap-1 px-1">
      {attachments.map(asset => <button key={asset.id} type="button" className="flex max-w-full items-center gap-1 truncate rounded bg-muted px-1.5 py-0.5 text-xs" onClick={() => {
        setAttachments(previous => previous.filter(item => item.id !== asset.id))
        void photoRequest(`/api/photos/${reply?.photoId ?? photo.id}/client-assets?assetId=${asset.id}`, shareToken, photoMutation('DELETE')).catch(() => {})
      }}>{asset.name}<X className="h-3 w-3 shrink-0" /></button>)}
    </div>}
    <CommentInput newComment={text} onCommentChange={setText} onSubmit={() => void submit()} loading={busy} selectedTimestamp={null} selectedVideoFps={24}
      currentVideoRestricted={Boolean(latestRestricted)} restrictionMessage={t('onlyLatestComment')}
      commentsDisabled={photo.status !== 'READY'}
      visibility={visibility} onVisibilityChange={setVisibility} showVisibilitySelector={internal}
      canUseInternalComments={canUseInternalComments} onInternalCommentRestricted={onInternalCommentRestricted ?? (() => openEnterpriseSupport({ feature: 'internal_comments' }))}
      mentionCandidates={roster} mentionedUserIds={mentions} onMentionedUserIdsChange={setMentions} attachmentAction={attachmentAction} sendInsideComposer />
    {error && <p role="alert" className="px-1 text-xs text-destructive">{error}</p>}
  </div>

  return <div data-comment-section className="flex h-full min-h-0 flex-col overflow-hidden bg-[hsl(var(--review-chrome,var(--card)))]">
    {reviewPanel && <ReviewDiscussionToggle count={items.length} collapsed={mobileCollapsed}
      onToggle={() => setMobileCollapsed(value => !value)} />}
    {reviewPanel ? <header className={`order-2 shrink-0 px-3 py-2.5 ${mobileCollapsed ? 'hidden sm:block' : ''}`}>
      <ReviewPanelTabs id={tabId} selected={tab} onChange={setTab} />
      {tab === 'discussion' && <div className="mt-3 flex items-center gap-1.5 text-[13px] font-medium">
        {discussionCopy('allComments')}
        <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded bg-muted px-1 text-[10px] text-muted-foreground">{items.length}</span>
      </div>}
    </header> : <header className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-sm font-semibold">
      <span>{t('comments')}</span><span className="text-xs font-normal text-muted-foreground">{items.length}</span>
    </header>}
    <div data-comment-scroll data-hide-scrollbar
      id={reviewPanel ? `${tabId}-panel` : undefined} role={reviewPanel ? 'tabpanel' : undefined}
      aria-labelledby={reviewPanel ? `${tabId}-${tab}` : undefined}
      className={`order-3 min-h-0 flex-1 overflow-y-auto ${reviewPanel && mobileCollapsed ? 'hidden sm:block' : ''} ${reviewPanel ? 'max-h-[48dvh] sm:max-h-none' : ''}`}>
      {reviewPanel && tab === 'info' ? reviewPanel.info : <div className="px-3">
        {items.length ? items.map(item => renderComment(item)) : <p className="py-7 text-center text-sm text-muted-foreground">{t('noComments')}</p>}
      </div>}
    </div>
    {reviewPanel ? <ReviewCommentComposer shown={reviewPanel.showComposer}>{composer}</ReviewCommentComposer> : composer}
  </div>
}
