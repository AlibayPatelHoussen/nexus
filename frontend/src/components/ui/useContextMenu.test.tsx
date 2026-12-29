import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useContextMenu } from './useContextMenu'

function Row({ onDelete }: { onDelete: () => void }) {
  const menu = useContextMenu()
  return (
    <>
      <button type="button" onClick={(e) => menu.openFrom(e.currentTarget, [{ label: 'Supprimer', onSelect: onDelete }])}>Actions</button>
      {menu.element}
    </>
  )
}

it('the « … » button closes its open menu, and opens it again right after a choice', () => {
  const onDelete = vi.fn()
  render(<Row onDelete={onDelete} />)
  const button = screen.getByText('Actions')
  const press = () => { fireEvent.pointerDown(button); fireEvent.click(button) }

  press()
  expect(screen.getByRole('menu')).toBeTruthy()
  press()
  expect(screen.queryByRole('menu')).toBeNull()

  vi.useFakeTimers({ now: Date.now() + 1000 })
  press()
  fireEvent.click(screen.getByRole('menuitem', { name: 'Supprimer' }))
  expect(onDelete).toHaveBeenCalledOnce()
  press()
  expect(screen.getByRole('menu')).toBeTruthy()
  vi.useRealTimers()
})
