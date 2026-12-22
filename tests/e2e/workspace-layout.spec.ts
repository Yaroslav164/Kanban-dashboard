import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Card } from '../../resources/js/board'

const user = { id: 1, email: 'workspace@example.test', name: 'Мария' }
const board = { id: 1, title: 'Доска проекта', role: 'owner' }
const boards = [
  board,
  ...Array.from({ length: 30 }, (_, id) => ({ ...board, id: id + 2, title: `Проект ${id + 2}` })),
]
const columns = Array.from({ length: 6 }, (_, index) => {
  const id = index + 1
  const cards: Card[] = Array.from({ length: 28 }, (_, cardIndex) => ({
    id: id * 100 + cardIndex,
    title: `Задача ${id}.${cardIndex + 1}`,
    column_id: id,
    description: 'Описание карточки для проверки длинной колонки',
    position: cardIndex + 1,
    start_date: null,
    due_date: '2026-11-24',
    completed: false,
    labels: [],
    checklists: [],
    assignee_ids: [],
  }))
  return { id, title: `Колонка ${id}`, cards }
})

async function openWorkspace(page: Page, lanes = columns) {
  await page.route('**/sanctum/csrf-cookie', (route) => route.fulfill({ status: 204 }))
  await page.routeWebSocket('**/app/**', () => {})
  const routes = new Map<string, unknown>([
    ['/api/auth/me', user],
    ['/api/boards', boards],
    ['/api/boards/1', { ...board, columns: lanes }],
    ['/api/boards/1/members', [{ ...user, role: 'owner' }]],
    ['/api/me/notifications', []],
    ['/api/me/tasks', []],
  ])
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    const data = path.endsWith('/activity') ? { comments: [], attachments: [] } : routes.get(path)
    return data === undefined ? route.fulfill({ status: 404 }) : route.fulfill({ json: { data } })
  })
  await page.goto('/boards?board=1')
  await expect(page.getByRole('heading', { name: board.title, exact: true })).toBeVisible()
}

function documentScroll(page: Page) {
  return page.evaluate(() => {
    const doc = document.documentElement
    return {
      height: doc.scrollHeight - doc.clientHeight,
      width: doc.scrollWidth - doc.clientWidth,
      y: window.scrollY,
    }
  })
}

function scrollPosition(locator: Locator, to?: number) {
  return locator.evaluate((item, position) => {
    for (
      let current = item.parentElement;
      current && current !== document.body;
      current = current.parentElement
    ) {
      if (
        ['auto', 'scroll'].includes(getComputedStyle(current).overflowY) &&
        current.scrollHeight > current.clientHeight
      ) {
        if (position !== undefined) current.scrollTop = position
        return current.scrollTop
      }
    }
    return -1
  }, to)
}

test('зависимости на узком экране не растягивают карточку и показывают обратную связь', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 680 })
  const [first, second, third] = columns[0].cards
  await openWorkspace(page, [
    {
      ...columns[0],
      cards: [
        { ...first, title: 'ДлинноеНазвание'.repeat(12) },
        { ...second, dependency_ids: [first.id], blocked: true },
        { ...third, dependency_ids: [second.id], blocked: true },
      ],
    },
  ])
  await page.getByRole('button', { name: second.title, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: second.title })
  const section = dialog.getByRole('region', { name: 'Зависимости' })
  await expect(section).toContainText(third.title)
  await expect(section.getByRole('combobox')).toBeDisabled()
  const main = dialog.locator('.card-main')
  expect(await main.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0)
  await section.getByRole('button', { name: 'Убрать зависимость ' + first.id }).click()
  await expect(dialog.getByRole('checkbox', { name: 'Карточка выполнена' })).toBeEnabled()
  await expect(section.getByRole('combobox')).toBeEnabled()
  expect(await main.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0)
})

for (const width of [320, 960, 1440]) {
  test(`меню не сжимают текст карточки и колонки при ширине ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 })
    const column = columns[0]
    await openWorkspace(page, [
      {
        ...column,
        title: 'Проверка'.repeat(7),
        cards: [
          {
            ...column.cards[0],
            title: 'Gggddbdd',
            description: 'Hdhdhdrhrh',
            assignee_ids: [user.id],
          },
          { ...column.cards[1], title: 'Проект'.repeat(6), description: 'Подробности'.repeat(5) },
        ],
      },
    ])
    const lane = page.locator('.lane').first()
    const heading = lane.locator('.lane-head h2')
    const original = await heading.boundingBox()
    const settings = lane.locator('.lane-head summary')
    await settings.click()
    await expect(lane.getByText('Настройки колонки')).toBeInViewport({ ratio: 1 })
    expect(await heading.boundingBox()).toEqual(original)
    await settings.press('Escape')
    const stack = lane.locator('.lane-cards')
    // Leave room for both cards, but force scrolling once the action menu opens.
    await stack.evaluate((node) => {
      const last = node.lastElementChild!
      const height = last.getBoundingClientRect().bottom - node.getBoundingClientRect().top + 16
      node.style.maxHeight = height + 'px'
    })
    expect(await stack.evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0)
    for (const index of [0, 1]) {
      const card = lane.locator('article').nth(index)
      const toggle = card.locator('summary')
      const layout = () =>
        card
          .locator('.card-body, strong, .card-description, summary, .board-card-assignees')
          .evaluateAll((nodes) =>
            nodes.map((node) => {
              const { x, y, width, height } = node.getBoundingClientRect()
              return { x, y, width, height }
            }),
          )
      const before = await layout()
      await toggle.click()
      await expect(card.getByText('Переместить…')).toBeVisible()
      expect(await layout()).toEqual(before)
      expect(await card.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0)
      expect(await stack.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeGreaterThan(
        0,
      )
      await toggle.press('Tab')
      await expect(card.getByText('Переместить…')).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(toggle).toBeFocused()
      expect(await layout()).toEqual(before)
    }
    expect(await stack.evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0)
    expect(await documentScroll(page)).toEqual({ height: 0, width: 0, y: 0 })
  })
}

test('длинные списки досок и карточек прокручиваются независимо в границах экрана', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await openWorkspace(page)
  const firstCard = page.getByRole('button', { name: 'Задача 1.1', exact: true })
  const secondCard = page.getByRole('button', { name: 'Задача 2.1', exact: true })
  const lastBoard = page.locator('aside').getByRole('button', { name: 'Проект 31', exact: true })
  const title = page.getByRole('heading', { name: 'Колонка 1', exact: true })
  const titlePosition = await title.boundingBox()
  const addCard = page
    .locator('.lane')
    .first()
    .getByRole('button', { name: /Добавить карточку/ })
  const addPosition = await addCard.boundingBox()

  expect(await documentScroll(page)).toEqual({ height: 0, width: 0, y: 0 })
  expect(titlePosition?.y).toBeLessThan(145)
  expect(await scrollPosition(firstCard, 250)).toBe(250)
  expect(await scrollPosition(secondCard)).toBe(0)
  expect(await scrollPosition(lastBoard)).toBe(0)
  expect(await title.boundingBox()).toEqual(titlePosition)
  expect(await addCard.boundingBox()).toEqual(addPosition)
  expect(await scrollPosition(lastBoard, 10000)).toBeGreaterThan(0)
  await expect(lastBoard).toBeInViewport()
  expect(await scrollPosition(firstCard)).toBe(250)
  expect(await scrollPosition(secondCard)).toBe(0)

  const lastCard = page.getByRole('button', { name: 'Задача 1.28', exact: true })
  expect(await scrollPosition(lastCard, 10000)).toBeGreaterThan(250)
  await expect(lastCard).toBeInViewport()
  await lastCard.click()
  await expect(page.getByRole('dialog', { name: 'Задача 1.28' })).toBeVisible()
  expect(await documentScroll(page)).toEqual({ height: 0, width: 0, y: 0 })

  await page.keyboard.press('Escape')
  const filters = page.getByRole('button', { name: 'Фильтры', exact: true })
  await page.getByRole('button', { name: 'Список', exact: true }).click()
  await filters.click()
  await page.getByRole('searchbox', { name: 'Поиск карточек' }).fill('Нет совпадений')
  await expect(filters).toHaveText(/Фильтры\s+1/)
  await expect(filters).toHaveAccessibleDescription('Активных фильтров: 1')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Сбросить фильтры', exact: true }).click()
  await expect(page.getByRole('table')).toBeVisible()
  await expect(filters).toHaveText('Фильтры')
  await expect(filters).toBeFocused()
})

test('на телефоне навигация и настройки сворачиваются, а колонки и представления остаются доступны', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 640 })
  await openWorkspace(page)
  const navigation = page.getByRole('button', { name: 'Навигация', exact: true })
  const settings = page.getByRole('button', { name: /Меню доски, текущий вид/ })
  const views = page.getByRole('group', { name: 'Представление доски', exact: true })
  const management = page.getByRole('group', { name: 'Управление доской', exact: true })
  const list = views.getByRole('button', { name: 'Список', exact: true })
  const sidebarBoard = page.locator('aside').getByRole('button', { name: board.title, exact: true })
  const team = page.getByRole('button', { name: 'Команда', exact: true })

  await expect(sidebarBoard).toBeHidden()
  await expect(settings).toHaveText(/Доска/)
  await expect(list).toBeHidden()
  await expect(team).toBeHidden()
  await navigation.click()
  await expect(navigation).toHaveAttribute('aria-expanded', 'true')
  await expect(sidebarBoard).toBeVisible()
  const lastBoard = page.locator('aside').getByRole('button', { name: 'Проект 31', exact: true })
  expect(await scrollPosition(lastBoard, 10000)).toBeGreaterThan(0)
  await expect(lastBoard).toBeInViewport()
  await sidebarBoard.click()
  await expect(navigation).toHaveAttribute('aria-expanded', 'false')
  await expect(sidebarBoard).toBeHidden()

  const lanes = page.locator('.lanes')
  expect(
    await lanes.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeGreaterThan(0)
  const firstCard = page.getByRole('button', { name: 'Задача 1.1', exact: true })
  expect(await scrollPosition(firstCard, 240)).toBe(240)
  await lanes.evaluate((element) => (element.scrollLeft = element.scrollWidth))
  await expect(page.getByRole('heading', { name: 'Колонка 6', exact: true })).toBeInViewport()
  expect(await documentScroll(page)).toEqual({ height: 0, width: 0, y: 0 })

  await settings.click()
  await expect(settings).toHaveAttribute('aria-expanded', 'true')
  await expect(management.getByRole('button', { name: 'Команда', exact: true })).toBeVisible()
  await list.click()
  await expect(settings).toHaveAttribute('aria-expanded', 'false')
  await expect(settings).toHaveText(/Список/)
  await expect(page.getByRole('table')).toBeVisible()
  expect(
    await scrollPosition(page.getByRole('button', { name: 'Задача 1.1', exact: true }), 240),
  ).toBe(240)
  expect(await documentScroll(page)).toEqual({ height: 0, width: 0, y: 0 })

  await settings.click()
  await views.getByRole('button', { name: 'Дела', exact: true }).click()
  await expect(page.locator('.tasks')).toBeVisible()
  await settings.click()
  await views.getByRole('button', { name: 'Календарь', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Календарь карточек' })).toBeVisible()
  await settings.click()
  await views.getByRole('button', { name: 'Доска', exact: true }).click()

  await settings.click()
  await page.getByRole('button', { name: 'Фильтры' }).click()
  await page.getByRole('searchbox', { name: 'Поиск карточек' }).fill('Задача 1.28')
  await expect(settings).toHaveText(/Доска.*1/s)
  await expect(page.getByRole('button', { name: 'Задача 1.28', exact: true })).toBeAttached()
  await expect(firstCard).toHaveCount(0)
  await page.keyboard.press('Escape')
  if ((await settings.getAttribute('aria-expanded')) === 'false') await settings.click()
  await team.click()
  await expect(settings).toHaveAttribute('aria-expanded', 'false')
  const dialog = page.getByRole('dialog', { name: 'Команда доски' })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  expect(await documentScroll(page)).toEqual({ height: 0, width: 0, y: 0 })

  await page.setViewportSize({ width: 320, height: 568 })
  await settings.click()
  await page.getByLabel('Действия с доской', { exact: true }).click()
  await page.getByRole('button', { name: 'Переименовать доску' }).click()
  const rename = page.getByRole('dialog')
  await expect(rename.getByRole('heading', { name: 'Редактировать доску' })).toBeVisible()
  await expect(rename.getByRole('button', { name: 'Сохранить', exact: true })).toBeInViewport()
  expect(await documentScroll(page)).toEqual({ height: 0, width: 0, y: 0 })
})

test('календарь сохраняет выбранный месяц после сброса фильтров без совпадений', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await openWorkspace(page)
  await page.getByRole('button', { name: 'Календарь', exact: true }).click()
  const calendar = page.getByRole('region', { name: 'Календарь карточек' })
  await calendar.getByRole('button', { name: 'Следующий месяц' }).click()
  const month = await calendar.getByRole('heading', { level: 2 }).textContent()
  const filters = page.getByRole('button', { name: 'Фильтры' })
  await filters.click()
  await page.getByRole('searchbox', { name: 'Поиск карточек' }).fill('Без совпадений')
  await expect(calendar).toBeHidden()
  await page.getByRole('button', { name: 'Сбросить фильтры', exact: true }).click()
  await expect(calendar.getByRole('heading', { level: 2 })).toHaveText(month)
})

test('на низком экране сообщение об ошибке не перекрывает нижние поля фильтра', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await openWorkspace(page)
  await page.route('**/api/cards/100/archive', (route) =>
    route.fulfill({ status: 503, json: { message: 'Архив временно недоступен. '.repeat(8) } }),
  )
  await page.getByLabel('Действия с карточкой Задача 1.1', { exact: true }).click()
  await page.getByRole('button', { name: 'Архивировать карточку', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Архив временно недоступен')
  const settings = page.getByRole('button', { name: /Меню доски, текущий вид/ })
  await settings.click()
  await page.getByRole('button', { name: 'Фильтры' }).click()
  const settingsPanel = await page.locator('#board-settings').boundingBox()
  expect(settingsPanel!.y + settingsPanel!.height).toBeLessThanOrEqual(568)
  const status = page.getByRole('combobox', { name: 'Статус', exact: true })
  await status.click({ timeout: 5000 })
  await expect(status).toBeInViewport()
  await status.selectOption('complete')
  await page.getByRole('searchbox', { name: 'Поиск карточек' }).fill('Без совпадений')
  await expect(settings).toHaveText(/Доска.*2/s)
  await expect(page.getByRole('heading', { name: 'Карточки не найдены' })).toBeVisible()
  await settings.click()
  await page.getByRole('button', { name: 'Сбросить фильтры', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Задача 1.1', exact: true })).toBeVisible()
  await expect(settings).not.toHaveText(/\d/)
  expect(await documentScroll(page)).toEqual({ height: 0, width: 0, y: 0 })
})
