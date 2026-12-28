import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

interface Option<T extends string> { value: T; label: string; /** Full name when the label is short. */ name?: string }

/** A labelled choice of a few options in one row. */
export function Segmented<T extends string>({ label, value, options, onChange, bare = false }: {
  label: string; value: T; options: readonly Option<T>[]; onChange: (v: T) => void; /** Without the visible label. */ bare?: boolean
}) {
  return <div className="field segmented-field">
    {!bare && <span className="field-label" aria-hidden="true">{label}</span>}
    <Tabs value={value} onValueChange={v => { if (v !== value) onChange(v as T) }}>
      <TabsList className="tabs-touch" aria-label={label}>{options.map(o =>
        <TabsTrigger key={o.value} value={o.value} aria-label={o.name} title={o.name}>{o.label}</TabsTrigger>)}</TabsList>
    </Tabs>
  </div>
}
