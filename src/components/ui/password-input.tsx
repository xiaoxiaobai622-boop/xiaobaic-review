import * as React from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from './button'
import { useTranslations } from 'next-intl'

export interface PasswordInputProps
  extends React.InputHTMLAttributes<HTMLInputElement> {
  showToggle?: boolean
  onVisibilityChange?: (visible: boolean) => void
}

const PasswordInput = React.forwardRef<HTMLInputElement, PasswordInputProps>(
  ({ className, showToggle = true, onVisibilityChange, ...props }, ref) => {
    const t = useTranslations('users')
    const [showPassword, setShowPassword] = React.useState(false)

    const handleToggle = () => {
      const nextValue = !showPassword
      setShowPassword(nextValue)
      onVisibilityChange?.(nextValue)
    }

    return (
      <div className="relative w-full">
        <input
          type={showPassword ? 'text' : 'password'}
          className={cn(
            'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background transition-[color,background-color,border-color,box-shadow,opacity] duration-[var(--motion-base)] file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
            showToggle && 'pr-10',
            className
          )}
          ref={ref}
          {...props}
        />
        {showToggle && (
          <div data-dialog-password="" className="absolute inset-y-0 right-0 flex items-center pr-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleToggle}
              onMouseDown={(event) => event.preventDefault()}
              className="h-7 w-7 p-0"
              disabled={props.disabled}
              aria-pressed={showPassword}
              title={showPassword ? t('hidePassword') : t('showPassword')}
              aria-label={showPassword ? t('hidePassword') : t('showPassword')}
            >
              {showPassword ? (
                <EyeOff className="h-4 w-4" />
              ) : (
                <Eye className="h-4 w-4" />
              )}
            </Button>
          </div>
        )}
      </div>
    )
  }
)
PasswordInput.displayName = 'PasswordInput'

export { PasswordInput }
