import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { EditorSection, SplitEditor } from './SplitEditor'

function Harness({ onClose = vi.fn(), onSubmit = vi.fn(), busy = false, error = '' }: { onClose?: () => void; onSubmit?: () => void; busy?: boolean; error?: string }) {
  const [name, setName] = useState('')
  return <SplitEditor title="Add thing" description="Test editor." formId="f1" busy={busy} dirty={name !== ''} onClose={onClose}
    submitLabel="Create thing" preview={<p>Preview of {name || 'nothing'}</p>}>
    <form id="f1" onSubmit={e => { e.preventDefault(); onSubmit() }}>
      <label htmlFor="n">Name</label><input id="n" value={name} onChange={e => setName(e.target.value)} />
      <EditorSection title="More" optional open={!!error}><label htmlFor="o">Owner</label><input id="o" />{error}</EditorSection>
    </form>
  </SplitEditor>
}

describe('SplitEditor', () => {
  it('shows the preview beside the form and submits the one form from the footer, once', async () => {
    const onSubmit = vi.fn()
    render(<Harness onSubmit={onSubmit} />)
    const user = userEvent.setup()
    expect(screen.getByRole('dialog', { name: 'Add thing' })).toHaveAccessibleDescription('Test editor.')
    expect(screen.getByRole('region', { name: 'Preview' })).toHaveTextContent('Preview of nothing')
    await user.type(screen.getByLabelText('Name'), 'abc')
    expect(screen.getByRole('region', { name: 'Preview' })).toHaveTextContent('Preview of abc')
    await user.click(screen.getByRole('button', { name: 'Create thing' }))
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll('form')).toHaveLength(1)
  })

  it('closes a clean form at once', async () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('asks before dropping changes, from Cancel, the close button and Escape alike', async () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Name'), 'abc')
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
    for (const open of [() => user.click(screen.getByRole('button', { name: 'Cancel' })), () => user.click(screen.getByRole('button', { name: 'Close' })), () => user.keyboard('{Escape}')]) {
      await open()
      expect(screen.getByRole('alert')).toHaveTextContent('Discard your changes?')
      expect(onClose).not.toHaveBeenCalled()
      await user.click(screen.getByRole('button', { name: 'Keep editing' }))
      expect(screen.getByLabelText('Name')).toHaveValue('abc')
    }
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('cannot be closed or submitted again while saving', async () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} busy />)
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    await userEvent.setup().keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a folded optional section opens when it gets an error', () => {
    const { rerender } = render(<Harness />)
    const details = screen.getByText('More').closest('details')!
    expect(details.open).toBe(false)
    rerender(<Harness error="Owner is too long." />)
    expect(details.open).toBe(true)
  })
})
