import { Fragment } from 'react'
import { BRAND } from '@/lib/marketing/brand'

/** 只让中文品牌整组换行，保留原有文本与标点。 */
export function BrandText({ children = BRAND.zh }: { children?: string }) {
  if (!children.includes(BRAND.zh)) return children
  const parts = children.split(BRAND.zh)
  return parts.map((part, index) => (
    <Fragment key={index}>
      {index > 0 && <span className="whitespace-nowrap">{BRAND.zh}</span>}
      {part}
    </Fragment>
  ))
}
