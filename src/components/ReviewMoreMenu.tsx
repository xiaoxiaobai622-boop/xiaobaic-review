'use client'

import { useId, useRef, useState } from 'react'
import { BookOpen, LifeBuoy, MoreHorizontal } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import Link from 'next/link'
import { helpLocale, helpPath } from '@/lib/help/messages'
import ReviewPopup from './ReviewPopup'
import { SharedHover } from './ui/SharedHover'
import popupStyles from './review-popup.module.css'


/** 顶栏「更多」：客服（仅后台审片页传 showSupport）与帮助。 */
export default function ReviewMoreMenu({ showSupport = false }: { showSupport?: boolean }) {
  const t = useTranslations('comments')
  const locale = useLocale()
  const isChinese = locale.startsWith('zh')
  const moreLabel = isChinese ? '更多' : t('more')
  const helpLabel = isChinese ? '帮助' : t('help')
  const supportLabel = isChinese ? '客服' : 'Support'
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const id = useId()

  return (
    <div className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        data-review-popup-trigger
        data-hover-item=""
        onClick={() => setOpen((current) => !current)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={moreLabel}
        title={moreLabel}
        className="inline-flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[6px] text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground [&[data-hover-item]]:hover:bg-transparent focus-visible:ring-2 focus-visible:ring-ring"
      >
        <MoreHorizontal className="h-[20px] w-[20px]" aria-hidden="true" />
      </button>
      <ReviewPopup
        id={id}
        open={open}
        onOpenChange={setOpen}
        anchor={triggerRef}
        label={moreLabel}
        role="menu"
        side="bottom"
        align="end"
        width={180}
      >
        <p className={popupStyles.heading}>{moreLabel}</p>
        <SharedHover radius={4} graceMs={80}>
          {showSupport && (
            <button
              type="button"
              role="menuitem"
              data-hover-item=""
              onClick={() => {
                setOpen(false)
                window.dispatchEvent(new Event('vidx-open-support'))
              }}
              className={popupStyles.item}
            >
              <LifeBuoy className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{supportLabel}</span>
            </button>
          )}
          <Link
            role="menuitem"
            data-hover-item=""
            href={helpPath(showSupport ? undefined : 'client-review-quickstart', helpLocale(locale.split('-')[0]))}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setOpen(false)}
            className={popupStyles.item}
          >
            <BookOpen className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{helpLabel}</span>
          </Link>
        </SharedHover>
      </ReviewPopup>
    </div>
  )
}
