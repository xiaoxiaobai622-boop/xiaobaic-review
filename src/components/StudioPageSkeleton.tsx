import { cn } from '@/lib/utils'

export type StudioPageSkeletonVariant = 'overview' | 'form' | 'members' | 'storage' | 'audit'

export function StudioPageSkeleton({
  label,
  className,
  variant = 'overview',
}: {
  label: string
  className?: string
  variant?: StudioPageSkeletonVariant
}) {
  return (
    <div className={cn('skeleton-group space-y-5', className)} aria-busy="true">
      <span className="sr-only" role="status" aria-live="polite">{label}</span>

      <div className="flex items-center justify-between gap-3">
        <div className="space-y-2">
          <div className="skeleton h-7 w-48 rounded-md" />
          <div className="skeleton h-3.5 w-64 rounded" />
        </div>
        {(variant === 'overview' || variant === 'form' || variant === 'members') && (
          <div className="skeleton h-9 w-28 rounded-lg" />
        )}
      </div>

      {variant === 'overview' && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="skeleton h-24 rounded-xl" />
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="skeleton h-56 rounded-xl" />
            <div className="skeleton h-56 rounded-xl" />
          </div>
        </>
      )}

      {variant === 'form' && (
        <div className="rounded-xl border border-border bg-card p-6 space-y-6">
          <div className="flex items-center gap-4">
            <div className="skeleton h-14 w-14 shrink-0 rounded-full" />
            <div className="space-y-2">
              <div className="skeleton h-5 w-36 rounded" />
              <div className="skeleton h-3.5 w-52 rounded" />
            </div>
          </div>
          <div className="space-y-4">
            {Array.from({ length: 3 }).map((_, index) => (
              <div key={index} className="space-y-2">
                <div className="skeleton h-4 w-24 rounded" />
                <div className="skeleton h-10 w-full rounded-md" />
              </div>
            ))}
          </div>
        </div>
      )}

      {variant === 'members' && (
        <>
          <div className="rounded-xl border border-border bg-card p-5 space-y-3">
            <div className="skeleton h-5 w-24 rounded" />
            <div className="skeleton h-8 w-40 rounded" />
            <div className="skeleton h-2 w-full rounded-full" />
          </div>
          <div className="rounded-xl border border-border bg-card p-5 space-y-3">
            <div className="skeleton h-5 w-28 rounded" />
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="skeleton h-10 rounded-lg sm:col-span-2" />
              <div className="skeleton h-10 rounded-lg" />
              <div className="skeleton h-10 rounded-lg" />
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-4 space-y-2.5">
            {Array.from({ length: 5 }).map((_, index) => (
              <div key={index} className="skeleton h-12 w-full rounded-md" />
            ))}
          </div>
        </>
      )}

      {variant === 'storage' && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {Array.from({ length: 3 }).map((_, index) => (
              <div key={index} className="rounded-xl border border-border bg-card p-5 space-y-3">
                <div className="skeleton h-4 w-24 rounded" />
                <div className="skeleton h-8 w-28 rounded" />
              </div>
            ))}
          </div>
          <div className="rounded-xl border border-border bg-card p-5 space-y-4">
            <div className="skeleton h-5 w-24 rounded" />
            <div className="skeleton h-2 w-full rounded-full" />
            <div className="grid gap-3 sm:grid-cols-4">
              {Array.from({ length: 4 }).map((_, index) => (
                <div key={index} className="skeleton h-4 rounded" />
              ))}
            </div>
          </div>
        </>
      )}

      {variant === 'audit' && (
        <>
          <div className="rounded-xl border border-border bg-card p-4">
            <div className="flex flex-wrap items-end gap-2">
              <div className="skeleton h-9 w-36 rounded-lg" />
              <div className="skeleton h-9 w-36 rounded-lg" />
              <div className="skeleton h-9 w-32 rounded-lg" />
              <div className="skeleton h-9 w-32 rounded-lg" />
              <div className="skeleton h-9 w-16 rounded-lg" />
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-4 space-y-2.5">
            <div className="skeleton h-5 w-28 rounded" />
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className="skeleton h-11 w-full rounded-md" />
            ))}
          </div>
        </>
      )}
    </div>
  )
}
