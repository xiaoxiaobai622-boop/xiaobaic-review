import Image from 'next/image'
import { BRAND } from '@/lib/marketing/brand'
import { cn } from '@/lib/utils'

type LogoMarkProps = {
  size?: number
  className?: string
  ariaHidden?: boolean
  alt?: string
}

export default function LogoMark({ size = 64, className, ariaHidden = false, alt }: LogoMarkProps) {
  return (
    <Image
      src="/icon.svg?v=aa1f4559"
      width={size}
      height={size}
      unoptimized
      loading="eager"
      className={cn('shrink-0 object-contain', className)}
      aria-hidden={ariaHidden}
      alt={ariaHidden ? '' : alt ?? BRAND.zh}
    />
  )
}
