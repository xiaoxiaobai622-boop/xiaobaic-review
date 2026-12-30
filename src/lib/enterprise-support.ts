'use client'

import type { PlanCapability } from '@/lib/team-entitlements'

export type SupportOpenContext = {
  teamId?: string | null
  teamName?: string | null
  feature?: PlanCapability | 'enterprise_upgrade'
  featureLabel?: string
  prefill?: string
}

const FEATURE_LABELS: Record<PlanCapability | 'enterprise_upgrade', string> = {
  hd_1080_playback: '1080P 高清视频审阅',
  source_quality_playback: '原画质视频审阅',
  asset_download: '审阅素材与视频下载',
  internal_comments: '内部评论',
  enterprise_upgrade: '企业版开通',
}

export function getFeatureLabel(feature?: PlanCapability | 'enterprise_upgrade'): string {
  if (!feature) return FEATURE_LABELS.enterprise_upgrade
  return FEATURE_LABELS[feature] || FEATURE_LABELS.enterprise_upgrade
}

export function buildEnterpriseSupportPrefill(context?: SupportOpenContext): string {
  if (context?.prefill) return context.prefill
  const teamPart = context?.teamName
    ? `${context.teamName}${context.teamId ? `（ID: ${context.teamId}）` : ''}`
    : context?.teamId
      ? `团队 ID: ${context.teamId}`
      : '当前团队'
  const featureText = context?.featureLabel || getFeatureLabel(context?.feature)
  return `你好，我希望为「${teamPart}」咨询开通企业版（${featureText}）。`
}

export function openEnterpriseSupport(context?: SupportOpenContext): void {
  if (typeof window === 'undefined') return
  const detail: SupportOpenContext = {
    ...context,
    prefill: buildEnterpriseSupportPrefill(context),
  }
  window.dispatchEvent(new CustomEvent('vidx-open-support', { detail }))
}
