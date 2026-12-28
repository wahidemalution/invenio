import { useState } from 'react'
import { Download, LoaderCircle } from 'lucide-react'
import { getFile } from '@/api/client'
import { Button } from '@/components/ui/button'
import { errorText } from '@/features/auth/messages'

/** The report as an Excel file. Fetched here, so a second click waits and a failure is shown. */
export function DownloadButton({ href }: { href?: string }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<{ href?: string; text: string }>()
  async function download(path: string) {
    if (busy) return
    setBusy(true)
    setFailed(undefined)
    try {
      const { blob, name } = await getFile(path)
      const url = URL.createObjectURL(blob)
      Object.assign(document.createElement('a'), { href: url, download: name }).click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch (e) {
      setFailed({ href, text: errorText(e) })
    } finally {
      setBusy(false)
    }
  }
  return <div className="download">
    {href ? <Button asChild><a href={href} download aria-disabled={busy || undefined} onClick={e => { e.preventDefault(); void download(href) }}>
      {busy ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Download />}{busy ? 'Preparing file…' : 'Download Excel'}</a></Button>
      : <Button disabled><Download />Download Excel</Button>}
    {failed && failed.href === href && <p className="field-error" role="alert">The file could not be downloaded. {failed.text}</p>}
  </div>
}
