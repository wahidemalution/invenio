import { useId, type ReactNode } from 'react'

interface Option { value: string; label: string }

interface SelectFieldProps extends Omit<React.ComponentProps<'select'>, 'id' | 'children'> {
  label: string
  options: Option[]
  /** Text of the empty choice; omit when a value is always required. */
  placeholder?: string
  hint?: ReactNode
  error?: string
}

/** Labelled native select; native controls keep keyboard and screen reader behaviour for free. */
export function SelectField({ label, options, placeholder, hint, error, ...select }: SelectFieldProps) {
  const id = useId()
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <select id={id} className="native-select" aria-invalid={error ? true : undefined} aria-describedby={describedBy} {...select}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
    {hint && <p className="field-hint" id={`${id}-hint`}>{hint}</p>}
    {error && <p className="field-error" id={`${id}-error`}>{error}</p>}
  </div>
}

interface TextAreaFieldProps extends Omit<React.ComponentProps<'textarea'>, 'id'> {
  label: string
  hint?: ReactNode
  error?: string
}

export function TextAreaField({ label, hint, error, ...area }: TextAreaFieldProps) {
  const id = useId()
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <textarea id={id} className="native-textarea" rows={3} aria-invalid={error ? true : undefined} aria-describedby={describedBy} {...area} />
    {hint && <p className="field-hint" id={`${id}-hint`}>{hint}</p>}
    {error && <p className="field-error" id={`${id}-error`}>{error}</p>}
  </div>
}

export function CheckField({ label, hint, ...input }: Omit<React.ComponentProps<'input'>, 'id' | 'type'> & { label: string; hint?: ReactNode }) {
  const id = useId()
  return <div className="field field-check">
    <input id={id} type="checkbox" aria-describedby={hint ? `${id}-hint` : undefined} {...input} />
    <label htmlFor={id}>{label}</label>
    {hint && <p className="field-hint" id={`${id}-hint`}>{hint}</p>}
  </div>
}
