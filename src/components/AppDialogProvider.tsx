"use client"

import { FormEvent, useEffect, useRef, useState } from "react"
import { AlertCircle, CheckCircle2, CircleHelp, Info, MessageSquareText, X } from "lucide-react"
import { useTranslations } from "next-intl"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import motion from "@/components/ui/surface-motion.module.css"
import { useRetainedValue } from "@/hooks/usePresence"
import { cn } from "@/lib/utils"

type DialogKind = "alert" | "confirm" | "prompt"
type DialogTone = "info" | "success" | "error" | "destructive"

interface DialogBaseOptions {
  title?: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: DialogTone
}

interface AlertOptions extends DialogBaseOptions {
  /** Keep the old blocking dialog only for failures that must be acknowledged. */
  blocking?: boolean
}

interface PromptOptions extends DialogBaseOptions {
  defaultValue?: string
  inputLabel?: string
  placeholder?: string
  required?: boolean
  maxLength?: number
}

interface DialogRequest extends DialogBaseOptions, PromptOptions {
  id: number
  kind: DialogKind
  resolve: (value: boolean | string | null | undefined) => void
}

let requestId = 0
const requestQueue: DialogRequest[] = []
const listeners = new Set<() => void>()

function emitQueueChange() {
  listeners.forEach((listener) => listener())
}

function enqueue<T>(request: Omit<DialogRequest, "id" | "resolve">): Promise<T> {
  return new Promise<T>((resolve) => {
    requestQueue.push({
      ...request,
      id: ++requestId,
      resolve: resolve as DialogRequest["resolve"],
    })
    emitQueueChange()
  })
}

function normalizeMessage(messageOrOptions: string | DialogBaseOptions): DialogBaseOptions {
  return typeof messageOrOptions === "string" ? { message: messageOrOptions } : messageOrOptions
}

export function appAlert(messageOrOptions: string | AlertOptions): Promise<void> {
  const { blocking, ...options } = normalizeMessage(messageOrOptions) as AlertOptions
  if (!blocking) {
    appNotice(options)
    return Promise.resolve()
  }
  return enqueue<void>({ kind: "alert", ...options })
}

export function appConfirm(messageOrOptions: string | DialogBaseOptions): Promise<boolean> {
  return enqueue<boolean>({ kind: "confirm", ...normalizeMessage(messageOrOptions) })
}

export function appPrompt(messageOrOptions: string | PromptOptions, defaultValue = ""): Promise<string | null> {
  const options = typeof messageOrOptions === "string"
    ? { message: messageOrOptions, defaultValue }
    : messageOrOptions
  return enqueue<string | null>({ kind: "prompt", ...options })
}

function inferTone(request: { title?: string; message: string; tone?: DialogTone }): DialogTone {
  if (request.tone) return request.tone
  const text = `${request.title || ""} ${request.message}`.toLowerCase()
  if (/删除|永久|移除|清除|退出|撤销|delete|remove|clear|leave|permanent|löschen|entfern|verwijder/.test(text)) {
    return "destructive"
  }
  if (/失败|错误|无法|error|failed|unable|fehl|mislukt/.test(text)) return "error"
  if (/成功|完成|success|completed|erfolgreich|geslaagd/.test(text)) return "success"
  return "info"
}

interface NoticeItem extends DialogBaseOptions {
  id: number
  tone: DialogTone
}

let noticeRequestId = 0
const activeNotices: NoticeItem[] = []
const noticeListeners = new Set<() => void>()

function emitNoticeChange() {
  noticeListeners.forEach((listener) => listener())
}

export function appNotice(messageOrOptions: string | DialogBaseOptions): void {
  const options = normalizeMessage(messageOrOptions)
  const tone = inferTone(options)
  const last = activeNotices[activeNotices.length - 1]
  if (last && last.message === options.message && last.tone === tone) return

  activeNotices.push({ ...options, id: ++noticeRequestId, tone })
  if (activeNotices.length > 4) activeNotices.shift()
  emitNoticeChange()
}

function dismissNotice(id: number) {
  const index = activeNotices.findIndex((notice) => notice.id === id)
  if (index === -1) return
  activeNotices.splice(index, 1)
  emitNoticeChange()
}

function Notice({ notice }: { notice: NoticeItem }) {
  const t = useTranslations("common")
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden)
  const remaining = useRef(notice.tone === "error" || notice.tone === "destructive" ? 5000 : 3000)
  const paused = hovered || focused || hidden

  useEffect(() => {
    const syncVisibility = () => setHidden(document.hidden)
    document.addEventListener("visibilitychange", syncVisibility)
    syncVisibility()
    return () => document.removeEventListener("visibilitychange", syncVisibility)
  }, [])

  useEffect(() => {
    if (paused) return
    const startedAt = Date.now()
    const timer = window.setTimeout(() => dismissNotice(notice.id), remaining.current)
    return () => {
      window.clearTimeout(timer)
      remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt))
    }
  }, [notice.id, paused])

  const NoticeIcon = notice.tone === "success"
    ? CheckCircle2
    : notice.tone === "error" || notice.tone === "destructive"
      ? AlertCircle
      : Info

  return (
    <div
      role="status"
      data-state="open"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
      }}
      className={cn(
        motion.surface,
        motion.floatingCard,
        "pointer-events-auto flex items-start gap-3 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-elevation-lg"
      )}
    >
      <div
        className={cn(
          "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
          notice.tone === "success" && "bg-success-visible text-success",
          (notice.tone === "error" || notice.tone === "destructive") && "bg-destructive-visible text-destructive",
          notice.tone === "info" && "bg-primary-visible text-primary"
        )}
        aria-hidden="true"
      >
        <NoticeIcon className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1">
        {notice.title && <p className="text-sm font-medium">{notice.title}</p>}
        <p className="whitespace-pre-line break-words text-sm text-muted-foreground">{notice.message}</p>
      </div>
      <button
        type="button"
        onClick={() => dismissNotice(notice.id)}
        aria-label={t("close")}
        className="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}

export function AppDialogProvider({ children }: { children: React.ReactNode }) {
  const t = useTranslations("common")
  const [request, setRequest] = useState<DialogRequest | null>(null)
  const [inputValue, setInputValue] = useState("")
  const [inputError, setInputError] = useState("")
  const inputRef = useRef<HTMLInputElement>(null)
  // Radix 的模态窗关掉时把焦点交还给 Dialog.Trigger，而这一枚窗是队列控的、没有 Trigger 那枚子节点：
  // 它照样 preventDefault 自己那步还原，于是一整串确认走完焦点掉回 <body>。开窗那一刻记下调用者，关窗自己接住。
  const openerRef = useRef<HTMLElement | null>(null)
  const retainedRequest = useRetainedValue(request, 150)
  const activeRequest = retainedRequest.value
  const [noticeItems, setNoticeItems] = useState<NoticeItem[]>([])

  useEffect(() => {
    const syncNotices = () => setNoticeItems([...activeNotices])
    noticeListeners.add(syncNotices)
    syncNotices()
    return () => {
      noticeListeners.delete(syncNotices)
    }
  }, [])

  useEffect(() => {
    const syncRequest = () => setRequest(requestQueue[0] || null)
    listeners.add(syncRequest)
    syncRequest()
    return () => {
      listeners.delete(syncRequest)
    }
  }, [])

  useEffect(() => {
    if (request?.kind !== "prompt") return
    setInputValue(request.defaultValue || "")
    setInputError("")
  }, [request])

  const finish = (value: boolean | string | null | undefined) => {
    if (!request) return
    const current = requestQueue[0]
    if (!current || current.id !== request.id) return
    requestQueue.shift()
    current.resolve(value)
    emitQueueChange()
  }

  const cancel = () => {
    if (request?.kind === "confirm") finish(false)
    else if (request?.kind === "prompt") finish(null)
    else finish(undefined)
  }

  const submitPrompt = (event: FormEvent) => {
    event.preventDefault()
    if (!request) return
    if (request.required && !inputValue.trim()) {
      setInputError(t("inputRequired"))
      inputRef.current?.focus()
      return
    }
    finish(inputValue)
  }

  const tone = activeRequest ? inferTone(activeRequest) : "info"

  let Icon = Info
  if (activeRequest?.kind === "prompt") {
    Icon = MessageSquareText
  } else if (tone === "success") {
    Icon = CheckCircle2
  } else if (tone === "error" || tone === "destructive") {
    Icon = AlertCircle
  } else if (activeRequest?.kind === "confirm") {
    Icon = CircleHelp
  }

  let title = activeRequest?.title
  if (!title) {
    if (activeRequest?.kind === "prompt") {
      title = t("inputTitle")
    } else if (activeRequest?.kind === "confirm") {
      title = t("confirmationTitle")
    } else if (tone === "error") {
      title = t("error")
    } else {
      title = t("noticeTitle")
    }
  }

  return (
    <>
      {children}
      <Dialog open={retainedRequest.open} onOpenChange={(open) => !open && cancel()}>
        <DialogContent
          hideClose
          className="w-[calc(100%-2rem)] max-w-[440px] gap-0 overflow-hidden rounded-2xl border-border/80 bg-card !p-0 shadow-[0_18px_45px_-18px_hsl(var(--foreground)/0.35)] sm:!p-0"
          onOpenAutoFocus={(event) => {
            openerRef.current = document.activeElement as HTMLElement | null
            if (activeRequest?.kind === "prompt") {
              event.preventDefault()
              window.setTimeout(() => inputRef.current?.focus(), 0)
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            openerRef.current?.focus()
          }}
        >
          <form noValidate onSubmit={activeRequest?.kind === "prompt" ? submitPrompt : (event) => event.preventDefault()}>
            <div className="flex items-start gap-3 px-5 pb-4 pt-5 sm:px-6 sm:pt-6">
              <div
                className={cn(
                  "mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full",
                  tone === "success" && "bg-success-visible text-success",
                  tone === "error" && "bg-destructive-visible text-destructive",
                  tone === "destructive" && "bg-destructive-visible text-destructive",
                  tone === "info" && "bg-primary-visible text-primary"
                )}
                aria-hidden="true"
              >
                <Icon className="h-[18px] w-[18px]" />
              </div>
              <DialogHeader className="min-w-0 flex-1 space-y-1.5 pr-1 text-left">
                <DialogTitle className="text-lg font-semibold leading-6">{title}</DialogTitle>
                <DialogDescription className="whitespace-pre-wrap break-words text-sm leading-6 text-muted-foreground">
                  {activeRequest?.message}
                </DialogDescription>
              </DialogHeader>
            </div>

            {activeRequest?.kind === "prompt" && (
              <div className="px-5 pb-5 sm:px-6">
                {activeRequest.inputLabel && (
                  <Label htmlFor="app-dialog-input" className="mb-2 block text-sm font-medium">
                    {activeRequest.inputLabel}
                  </Label>
                )}
                <Input
                  ref={inputRef}
                  id="app-dialog-input"
                  value={inputValue}
                  onChange={(event) => {
                    setInputValue(event.target.value)
                    if (inputError) setInputError("")
                  }}
                  placeholder={activeRequest.placeholder}
                  aria-required={activeRequest.required}
                  maxLength={activeRequest.maxLength}
                  aria-invalid={Boolean(inputError)}
                  aria-describedby={inputError ? "app-dialog-input-error" : undefined}
                  className={cn("h-11 rounded-full bg-muted/45 px-4 text-base sm:text-sm", inputError && "border-destructive focus-visible:ring-destructive")}
                />
                {inputError && (
                  <p id="app-dialog-input-error" className="mt-2 text-sm text-destructive" role="alert">
                    {inputError}
                  </p>
                )}
              </div>
            )}

            <DialogFooter className="!flex !flex-col !items-stretch !justify-start gap-2 border-t border-border/70 bg-muted/35 px-5 py-3 sm:!flex-col sm:!items-stretch sm:!justify-start sm:px-6">
              <Button
                type={activeRequest?.kind === "prompt" ? "submit" : "button"}
                variant={tone === "destructive" || tone === "error" ? "destructive" : "default"}
                onClick={activeRequest?.kind === "prompt" ? undefined : () => finish(activeRequest?.kind === "confirm" ? true : undefined)}
                className="order-1 h-10 w-full rounded-full"
              >
                {activeRequest?.confirmLabel || (activeRequest?.kind === "alert" ? t("close") : t("confirm"))}
              </Button>
              {activeRequest?.kind !== "alert" && (
                <Button type="button" variant="outline" onClick={cancel} className="order-2 h-10 w-full rounded-full bg-card">
                  {activeRequest?.cancelLabel || t("cancel")}
                </Button>
              )}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <div
        data-app-notice-stack
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed bottom-4 right-4 z-[120] flex w-[min(92vw,380px)] flex-col gap-2 transition-[bottom] duration-150 ease-out"
      >
        {noticeItems.map((notice) => <Notice key={notice.id} notice={notice} />)}
      </div>
    </>
  )
}
