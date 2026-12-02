'use client'

import { useRef, useState } from 'react'
import { Check, ChevronDown, CornerLeftUp, Folder } from 'lucide-react'
import { useTranslations } from 'next-intl'
import ReviewPopup from '@/components/ReviewPopup'
import { SharedHover } from '@/components/ui/SharedHover'

export interface BreadcrumbFolderItem {
  id: string
  name: string
  count: number
}

interface ProjectFolderBreadcrumbProps {
  activeFolder: BreadcrumbFolderItem
  folders: BreadcrumbFolderItem[]
  onSelectFolder: (folderId: string | null) => void
}

/**
 * Header breadcrumb tail for an open project folder, offering quick root return
 * and single-click switching across sibling folders.
 */
export default function ProjectFolderBreadcrumb({
  activeFolder,
  folders,
  onSelectFolder,
}: ProjectFolderBreadcrumbProps) {
  const t = useTranslations('videoUi')
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)

  return (
    <div className="relative min-w-0">
      <button
        ref={triggerRef}
        type="button"
        data-hover-item=""
        onClick={() => setOpen((current) => !current)}
        className="flex min-w-0 items-center gap-1 rounded px-1.5 py-0.5 text-sm font-semibold text-foreground outline-none hover:bg-foreground/[0.06] [&[data-hover-item]]:hover:bg-transparent focus-visible:ring-2 focus-visible:ring-ring"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="max-w-[14rem] truncate">{activeFolder.name}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      </button>

      <ReviewPopup
        id="project-folder-switcher"
        open={open}
        onOpenChange={setOpen}
        anchor={triggerRef}
        label={activeFolder.name}
        side="bottom"
        align="start"
        width={240}
      >
        <div className="max-h-72 overflow-y-auto p-1">
          <SharedHover radius={4} graceMs={80}>
            <button
              type="button"
              data-hover-item=""
              onClick={() => {
                setOpen(false)
                onSelectFolder(null)
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-2 text-left text-[12.5px] text-foreground hover:bg-transparent focus-visible:bg-accent focus-visible:outline-none"
            >
              <CornerLeftUp className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{t('rootFolder')}</span>
            </button>
            <div className="my-1 border-t border-border/70" />
            {folders.map((folder) => {
              const isCurrent = folder.id === activeFolder.id
              return (
                <button
                  key={folder.id}
                  type="button"
                  data-hover-item=""
                  aria-current={isCurrent ? 'true' : undefined}
                  onClick={() => {
                    setOpen(false)
                    if (!isCurrent) onSelectFolder(folder.id)
                  }}
                  className={`flex w-full items-center gap-2 rounded px-2 py-2 text-left text-[12.5px] hover:bg-transparent focus-visible:bg-accent focus-visible:outline-none ${
                    isCurrent ? 'font-semibold text-foreground' : 'text-foreground'
                  }`}
                >
                  <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                  <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">{folder.count}</span>
                  {isCurrent && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                </button>
              )
            })}
          </SharedHover>
        </div>
      </ReviewPopup>
    </div>
  )
}
