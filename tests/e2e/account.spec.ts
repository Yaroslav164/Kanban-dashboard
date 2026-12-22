import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'

test('после совпадения email вход продолжает привязку, а профиль показывает способы входа', async ({
  page,
}) => {
  const email = randomUUID() + '@example.test'
  const password = 'Test-pass123'
  await page.goto('/')
  await expect(page).toHaveTitle('TaskFlow · Канбан')
  await expect(page.getByText('TaskFlow', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Создать аккаунт' }).click()
  await expect(page.getByRole('link', { name: /Зарегистрироваться через GitHub/ })).toBeVisible()
  await page.getByLabel('Имя', { exact: true }).fill('Имя до изменения')
  await page.getByLabel('Электронная почта').fill(email)
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  await page.getByLabel('Повторите пароль').fill(password)
  await page.getByRole('button', { name: 'Создать аккаунт', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Мои доски' })).toBeVisible()
  await page.locator('.profile summary').click()
  await page.getByRole('button', { name: 'Выйти' }).click()
  await expect(page.getByRole('heading', { name: 'Вход', exact: true })).toBeVisible()

  const linkPath = '/auth/github/redirect?intent=link'
  await page.route('**/auth/github/redirect?intent=link', (route) =>
    route.fulfill({ status: 302, headers: { location: '/settings/account' } }),
  )
  await page.goto('/login?oauth=account_exists')
  await expect(page.getByRole('heading', { name: 'Подключить GitHub' })).toBeVisible()
  await page.getByLabel('Электронная почта').fill(email)
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  const linkRequest = page.waitForRequest((request) => request.url().endsWith(linkPath))
  await page.getByRole('button', { name: 'Войти и привязать GitHub' }).click()
  await linkRequest
  const settings = page.getByRole('dialog', { name: 'Настройки аккаунта' })
  await expect(settings.getByText('Пароль установлен')).toBeVisible()
  await expect(settings.getByRole('link', { name: 'Привязать GitHub' })).toBeVisible()
  await expect(settings.getByLabel('Электронная почта')).toHaveValue(email)
  await settings.getByLabel('Имя', { exact: true }).fill('Новое имя')
  await settings.getByRole('button', { name: 'Сохранить имя' }).click()
  await expect(settings.getByRole('status')).toHaveText('Имя сохранено.')
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
  await expect(page.locator('.profile summary')).toContainText('Новое имя')
  await page.reload()
  await page.locator('.profile summary').click()
  await page.getByRole('button', { name: 'Настройки аккаунта' }).click()
  await expect(settings.getByLabel('Имя', { exact: true })).toHaveValue('Новое имя')
})
