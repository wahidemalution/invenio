import { expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ListPage, ListToolbar } from './ListPage'

const page = (dialogOpen: boolean, row: boolean) => <ListPage dialogOpen={dialogOpen}>
  <ListToolbar label="Filters" filtered={false} onClear={() => {}}><input aria-label="Search" /></ListToolbar>
  {row && <button>Delete row</button>}
</ListPage>

it('moves the focus to the filters when the row that opened the dialog is gone', async () => {
  const { rerender } = render(page(false, true))
  await userEvent.click(screen.getByRole('button', { name: 'Delete row' }))
  rerender(page(true, true))
  rerender(page(false, true))
  expect(screen.getByRole('button', { name: 'Delete row' })).toHaveFocus()
  rerender(page(false, false))
  expect(screen.getByLabelText('Search')).toHaveFocus()
})
