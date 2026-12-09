import { useId, type ReactNode } from 'react'
import { Input } from '@/components/ui/input'

interface FieldProps extends Omit<React.ComponentProps<'input'>, 'id'> {
  label: string
  hint?: ReactNode
  error?: string
}

/** Labelled input with hint and error text wired through aria attributes. */
export function Field({ label, hint, error, ...input }: FieldProps) {
  const id = useId()
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <Input id={id} aria-invalid={error ? true : undefined} aria-describedby={describedBy} {...input} />
    {hint && <p className="field-hint" id={`${id}-hint`}>{hint}</p>}
    {error && <p className="field-error" id={`${id}-error`}>{error}</p>}
  </div>
}

/** Form-level error shown above the submit button and announced. */
export function FormError({ children }: { children?: ReactNode }) {
  if (!children) return null
  return <p className="form-error" role="alert">{children}</p>
}
