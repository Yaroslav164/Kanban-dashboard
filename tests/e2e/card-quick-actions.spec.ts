import { expect, test } from '@playwright/test'
import type { Card } from '../../resources/js/board'

test('исполнители и перенос в другую колонку доступны с телефона', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 })
  const user = { id: 1, name: 'Мария Иванова', email: 'maria@example.test' }
  const teammate = { id: 2, name: 'Иван Петров', email: 'ivan@example.test' }
  const board = { id: 1, title: 'Рабочая доска', role: 'owner' }
  let card: Card = {
    id: 10,
    title: 'Подготовить отчёт',
    column_id: 1,
    position: 1024,
    description: null,
    start_date: null,
    due_date: null,
    completed: false,
    labels: [],
    assignee_ids: [1, 2, 3],
    checklists: [],
  }
  await page.route('**/sanctum/csrf-cookie', (route) => route.fulfill({ status: 204 }))
  await page.routeWebSocket('**/app/**', () => {})
  await page.route('**/api/**', (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/api/cards/10/move' && request.method() === 'POST') {
      expect(request.postDataJSON()).toEqual({
        column_id: 2,
        previous_card_id: null,
        next_card_id: null,
      })
      card = { ...card, column_id: 2 }
      return route.fulfill({ json: { data: card } })
    }
    const data: Record<string, unknown> = {
      '/api/auth/me': user,
      '/api/boards': [board],
      '/api/boards/1': {
        ...board,
        columns: [
          { id: 1, title: 'В работе', cards: card.column_id === 1 ? [card] : [] },
          { id: 2, title: 'Готово', cards: card.column_id === 2 ? [card] : [] },
        ],
      },
      '/api/boards/1/members': [
        { ...user, role: 'owner' },
        { ...teammate, role: 'editor' },
      ],
      '/api/me/notifications': [],
    }
    return path in data
      ? route.fulfill({ json: { data: data[path] } })
      : route.fulfill({ status: 404 })
  })
  await page.goto('/boards?board=1')

  const sourceCard = page.getByRole('region', { name: 'Карточки: В работе' }).locator('article')
  await expect(sourceCard.getByText('Мария', { exact: true })).toBeVisible()
  const assignees = sourceCard.getByRole('button', { name: 'Все исполнители' })
  await expect(assignees).toHaveText('+2')
  await assignees.click()
  const assigneeDialog = page.getByRole('dialog', { name: 'Исполнители' })
  await expect(assigneeDialog.getByRole('listitem').locator('span:last-child')).toHaveText([
    'Мария Иванова',
    'Иван Петров',
    'Участник #3',
  ])
  await page.keyboard.press('Escape')
  await expect(assignees).toBeFocused()

  const actions = sourceCard.getByLabel('Действия с карточкой Подготовить отчёт')
  await actions.press('Enter')
  await expect(sourceCard.getByRole('button', { name: 'Переместить…' })).toBeVisible()
  await expect(sourceCard.locator('.menu button')).toHaveText([
    'Переместить…',
    'Архивировать карточку',
    'Удалить карточку',
  ])
  await sourceCard.getByRole('button', { name: 'Переместить…' }).press('Enter')
  const moveDialog = page.getByRole('dialog', { name: 'Переместить карточку' })
  const currentColumn = moveDialog.getByRole('button', { name: /В работе/ })
  await expect(currentColumn).toBeDisabled()
  await expect(currentColumn).toContainText('Текущая')
  await moveDialog.getByRole('button', { name: 'Готово' }).press('Enter')
  await expect(moveDialog).toBeHidden()
  const destinationCard = page
    .getByRole('region', { name: 'Карточки: Готово' })
    .getByRole('button', { name: 'Подготовить отчёт' })
  await expect(destinationCard).toBeVisible()
  await expect(destinationCard).toBeFocused()
})
