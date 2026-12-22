<script setup lang="ts">
import CardPriority from './CardPriority.vue'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { HttpError, request } from './api'
import {
  useBoard,
  type User,
  type Summary,
  type Card,
  type Column,
  type BoardMember,
} from './board'
import BoardArchive from './BoardArchive.vue'
import AccountSettings from './AccountSettings.vue'
import BoardFilters from './BoardFilters.vue'
import BoardTeam from './BoardTeam.vue'
import BoardViews from './BoardViews.vue'
import CardDetails from './CardDetails.vue'
import CardTemplatePicker from './CardTemplatePicker.vue'
import SaveCardTemplate from './SaveCardTemplate.vue'
import MyTasks from './MyTasks.vue'
import Inbox from './Inbox.vue'
import { dateKey, emptyCardFilters, matchesCard, type AssignedTask } from './board-views'
import type { CardTemplate } from './card-templates'
import { subscribe } from './realtime'

const store = useBoard(),
  user = ref<User | null>(null),
  loading = ref(true),
  busy = ref(false)
const register = ref(false),
  message = ref(''),
  query = ref('')
const name = ref(''),
  email = ref(''),
  password = ref(''),
  confirm = ref('')
const dragged = ref<number | null>(null)
const insertion = ref<{ columnId: number; before: number | null; endOffscreen: boolean } | null>(
  null,
)
const views = [
  { id: 'board', label: 'Доска' },
  { id: 'list', label: 'Список' },
  { id: 'tasks', label: 'Дела' },
  { id: 'calendar', label: 'Календарь' },
] as const
const view = ref<(typeof views)[number]['id']>('board')
const currentView = computed(() => views.find(({ id }) => id === view.value)?.label)
const navigationOpen = ref(false)
const settingsOpen = ref(false)
const filtersOpen = ref(false)
const navigationToggle = ref<HTMLButtonElement>()
const settingsToggle = ref<HTMLButtonElement>()
const filtersToggle = ref<HTMLButtonElement>()
let editorReturnFocus: HTMLButtonElement | undefined
const myTasks = ref(false)
const realtimeRevision = ref(0)
const filters = ref(emptyCardFilters())
const activeFilterCount = computed(() => {
  const { query, ...selections } = filters.value
  return Number(Boolean(query.trim())) + Object.values(selections).filter(Boolean).length
})
const filtersActive = computed(() => activeFilterCount.value > 0)
const filteredColumns = computed(() => {
  const columns = store.active?.columns ?? []
  if (!filtersActive.value) return columns
  const today = dateKey(new Date())
  return columns.map((column) => ({
    ...column,
    cards: column.cards.filter((card) => matchesCard(card, filters.value, today)),
  }))
})
const noFilterMatches = computed(
  () => filtersActive.value && !filteredColumns.value.some(({ cards }) => cards.length),
)
const filterLabels = computed(() => {
  const labels =
    store.active?.columns.flatMap(({ cards }) =>
      cards.flatMap(({ labels }) => labels.map(({ name }) => name)),
    ) ?? []
  return [...new Set([...(filters.value.label ? [filters.value.label] : []), ...labels])].sort(
    (a, b) => a.localeCompare(b, 'ru'),
  )
})
const members = ref<BoardMember[]>([])
const memberError = ref(false)
const membersRetry = ref(0)
watch(
  () => store.selected,
  () => {
    filters.value = emptyCardFilters()
    filtersOpen.value = false
    closeSettings()
    members.value = []
  },
)
watch(
  () => [store.active?.id, realtimeRevision.value, membersRetry.value] as const,
  async ([boardId], _, onCleanup) => {
    memberError.value = false
    if (!boardId) return
    let current = true
    onCleanup(() => {
      current = false
    })
    try {
      const list = await request<BoardMember[]>('/api/boards/' + boardId + '/members')
      if (current) members.value = list
    } catch {
      if (current) memberError.value = true
    }
  },
)
const filterMembers = computed(() => {
  const available = new Map(members.value.map((member) => [member.id, member]))
  if (user.value && !available.has(user.value.id))
    available.set(user.value.id, { ...user.value, role: 'viewer' })
  const ids =
    store.active?.columns.flatMap(({ cards }) =>
      cards.flatMap(({ assignee_ids }) => assignee_ids),
    ) ?? []
  for (const id of ids) {
    if (!available.has(id))
      available.set(id, { id, name: 'Участник #' + id, email: '', role: 'viewer' })
  }
  if (typeof filters.value.assignee === 'number' && !available.has(filters.value.assignee)) {
    const id = filters.value.assignee
    available.set(id, { id, name: 'Участник #' + id, email: '', role: 'viewer' })
  }
  return [...available.values()]
})
const assigneeLabels = computed(() => {
  const knownIds = new Set([user.value?.id, ...members.value.map(({ id }) => id)])
  return new Map(
    filterMembers.value.map(({ id, name }) => {
      const words = name.trim().split(/\s+/)
      const initials = words
        .slice(0, 2)
        .map((word) => Array.from(word)[0])
        .join('')
        .toLocaleUpperCase()
      return [
        id,
        {
          name,
          short: knownIds.has(id) ? words[0] : name,
          initials: knownIds.has(id) ? initials : '?',
        },
      ]
    }),
  )
})
const quickDialog = ref<HTMLDialogElement>()
const quickAction = ref<{ kind: 'assignees' | 'move'; cardId: number; boardId: number }>()
const quickCard = computed(() => {
  const board = store.active
  const action = quickAction.value
  if (!board || action?.boardId !== board.id) return
  return board.columns.flatMap(({ cards }) => cards).find(({ id }) => id === action.cardId)
})
let quickReturnFocus: HTMLElement | null = null
let quickMovedCardId: number | undefined

watch([quickCard, () => store.can('cards.move')], ([card, canMove]) => {
  if (!card || (quickAction.value?.kind === 'move' && !canMove)) quickDialog.value?.close()
})
async function openQuickAction(kind: 'assignees' | 'move', card: Card, event: Event) {
  if (!store.active) return
  const button = event.currentTarget as HTMLButtonElement
  quickReturnFocus =
    kind === 'move' ? (button.closest('details')?.querySelector('summary') ?? button) : button
  quickAction.value = { kind, cardId: card.id, boardId: store.active.id }
  await nextTick()
  if (quickCard.value && (kind === 'assignees' || store.can('cards.move'))) {
    quickDialog.value?.showModal()
  }
}
async function finishQuickAction() {
  if (quickDialog.value?.open) return
  const previous = quickReturnFocus
  const moved = quickMovedCardId
  quickAction.value = undefined
  quickReturnFocus = null
  quickMovedCardId = undefined
  await nextTick()
  const target = moved === undefined ? null : document.getElementById('board-card-' + moved)
  // Native dialog close may restore focus before this event runs.
  if (target) target.focus()
  else if (document.activeElement === document.body) previous?.focus()
}
function chooseColumn(card: Card, column: Column) {
  quickMovedCardId = card.id
  quickDialog.value?.close()
  void moveCard(card.id, column)
}
const detail = ref<{ boardId: number; cardId: number } | null>(null),
  detailDialog = ref<HTMLDialogElement>()
const cardActionError = ref('')
const detailCard = computed(() => {
  const board = store.active
  const selected = detail.value
  if (!board || selected?.boardId !== board.id) return null
  return board.columns.flatMap((column) => column.cards).find(({ id }) => id === selected.cardId)
})
const editor = ref<{
  kind: 'доска' | 'колонка' | 'карточка'
  path: string
  boardId: number | null
  id?: number
  remove?: boolean
} | null>(null)
const title = ref(''),
  description = ref(''),
  wipLimit = ref<number | ''>(''),
  dialog = ref<HTMLDialogElement>(),
  firstField = ref<HTMLInputElement>()
const template = ref<CardTemplate | null>(null)
const visible = computed(() =>
  store.boards.filter((b) => b.title.toLocaleLowerCase().includes(query.value.toLocaleLowerCase())),
)
let disconnect: (() => void) | undefined
let navigationVersion = 0
const accountOpen = ref(false)
const accountNotice = ref('')
const accountLinked = ref(false)
const continueGithubLink = ref(false)
const oauthErrors: Record<string, string> = {
  invalid_state: 'Срок запроса истёк. Войдите снова.',
  denied: 'Вход через GitHub отменён.',
  email_unverified: 'Подтвердите основной email в GitHub.',
  identity_in_use: 'Этот аккаунт GitHub уже привязан.',
  provider_unavailable: 'GitHub временно недоступен.',
}
function closeNavigation(restoreFocus = false) {
  if (!navigationOpen.value) return
  navigationOpen.value = false
  if (restoreFocus) navigationToggle.value?.focus()
}
function closeSettings(restoreFocus = false) {
  if (!settingsOpen.value) return
  settingsOpen.value = false
  if (restoreFocus) settingsToggle.value?.focus()
}
function closeOnFocusExit(event: FocusEvent, closePanel: () => void) {
  if (
    event.relatedTarget instanceof Node &&
    event.currentTarget instanceof HTMLElement &&
    !event.currentTarget.contains(event.relatedTarget)
  )
    closePanel()
}
function toggleNavigation() {
  closeSettings()
  navigationOpen.value = !navigationOpen.value
}
function toggleSettings() {
  closeNavigation()
  settingsOpen.value = !settingsOpen.value
}
function closeFilters(event: KeyboardEvent) {
  if (!filtersOpen.value) return
  event.stopPropagation()
  filtersOpen.value = false
  filtersToggle.value?.focus()
}
function resetBoardFilters() {
  filters.value = emptyCardFilters()
  void nextTick(() => {
    if (filtersToggle.value?.getClientRects().length) filtersToggle.value.focus()
    else restoreSettingsFocus()
  })
}
function selectView(next: (typeof views)[number]['id']) {
  view.value = next
  closeSettings(true)
}
function restoreSettingsFocus() {
  if (settingsToggle.value?.getClientRects().length) settingsToggle.value.focus()
}
function closeActionMenu(event: Event) {
  const menu = (event.currentTarget as HTMLElement).closest('details')
  if (!menu || !(event.target instanceof HTMLElement) || !event.target.closest('button')) return
  menu.open = false
  menu.querySelector('summary')?.focus()
}
function closeDetails(event: KeyboardEvent) {
  const menu = event.currentTarget as HTMLDetailsElement
  if (!menu.open) return
  event.stopPropagation()
  menu.open = false
  menu.querySelector('summary')?.focus()
}
function toggleRegister() {
  if (continueGithubLink.value) {
    continueGithubLink.value = false
    history.replaceState(null, '', '/login')
    return
  }
  register.value = !register.value
  message.value = ''
}
function endDrag() {
  dragged.value = null
  insertion.value = null
}
function report(e: unknown) {
  message.value =
    e instanceof HttpError && e.status === 409
      ? 'Порядок изменился в другой вкладке. Повторите перенос.'
      : e instanceof Error
        ? e.message
        : 'Не удалось выполнить запрос.'
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  message.value = ''
  try {
    await fn()
  } catch (e) {
    report(e)
    if (store.active && e instanceof HttpError && (e.status === 403 || e.status === 404)) {
      syncBoard()
    }
  } finally {
    busy.value = false
  }
}
async function session(u: User) {
  user.value = u
  disconnect?.()
  disconnect = subscribe(u.id, () => {
    realtimeRevision.value++
    syncBoard()
  })
  const params = new URLSearchParams(location.search)
  myTasks.value = params.get('view') === 'assigned'
  const id = Number(params.get('board'))
  await store.select(id > 0 ? id : null)
}
function syncBoard() {
  void store.refresh().catch(report)
}
function syncAccess() {
  membersRetry.value++
  syncBoard()
}
onMounted(async () => {
  const oauth = new URLSearchParams(location.search).get('oauth')
  const accountRoute = location.pathname === '/settings/account'
  continueGithubLink.value = oauth === 'account_exists' && !accountRoute
  if (oauth && !accountRoute && !continueGithubLink.value)
    message.value = oauthErrors[oauth] || 'Не удалось войти через GitHub.'
  try {
    await request('/sanctum/csrf-cookie')
    await session(await request<User>('/api/auth/me'))
    if (accountRoute) {
      accountLinked.value = oauth === 'linked'
      accountNotice.value = accountLinked.value
        ? 'GitHub подключён. Теперь через него можно войти в этот аккаунт.'
        : oauthErrors[oauth ?? ''] || ''
      accountOpen.value = true
    }
  } catch (e) {
    if (!(e instanceof HttpError && e.status === 401)) report(e)
  } finally {
    loading.value = false
  }
})
onUnmounted(() => disconnect?.())
async function authenticate() {
  await run(async () => {
    await request('/sanctum/csrf-cookie')
    const fields = { email: email.value, password: password.value }
    const u = register.value
      ? await request<User>('/api/auth/register', 'POST', {
          ...fields,
          name: name.value,
          password_confirmation: confirm.value,
        })
      : await request<User>('/api/auth/login', 'POST', fields)
    password.value = ''
    confirm.value = ''
    if (continueGithubLink.value) {
      window.location.assign('/auth/github/redirect?intent=link')
      return
    }
    history.replaceState(null, '', '/boards')
    await session(u)
  })
}
function closeAccount() {
  accountOpen.value = false
  accountNotice.value = ''
  accountLinked.value = false
  if (location.pathname === '/settings/account') history.replaceState(null, '', '/boards')
}
function updateAccount(updated: User) {
  user.value = updated
  if (store.active) syncAccess()
}
async function logout() {
  await run(async () => {
    await request('/api/auth/logout', 'POST')
    closeNavigation()
    closeSettings()
    disconnect?.()
    store.reset()
    myTasks.value = false
    register.value = false
    continueGithubLink.value = false
    user.value = null
    history.replaceState(null, '', '/login')
  })
}
async function select(id: number | null) {
  closeNavigation(true)
  closeSettings()
  const current = ++navigationVersion
  myTasks.value = false
  history.replaceState(null, '', id ? '/boards?board=' + id : '/boards')
  await store.select(id)
  return current === navigationVersion
}
async function openMyTasks() {
  closeNavigation(true)
  closeSettings()
  navigationVersion++
  myTasks.value = true
  history.replaceState(null, '', '/boards?view=assigned')
  await store.select(null)
}

async function openLinkedCard(boardId: number, cardId: number) {
  if (!(await select(boardId))) return
  const card = store.active?.columns.flatMap(({ cards }) => cards).find(({ id }) => id === cardId)
  if (!card) throw new Error('Карточка больше недоступна.')
  await openCard(card)
}

function openAssignedTask(task: AssignedTask) {
  void openLinkedCard(task.board_id, task.id).catch(report)
}

function openInboxCard({ boardId, cardId }: { boardId: number; cardId: number }) {
  void openLinkedCard(boardId, cardId).catch(report)
}

async function openCard(card: Card) {
  if (!store.active) return
  closeNavigation(true)
  closeSettings(true)
  cardActionError.value = ''
  detail.value = { boardId: store.active.id, cardId: card.id }
  await nextTick()
  if (detailCard.value && !detailDialog.value?.open) detailDialog.value?.showModal()
}
function closeCard() {
  detailDialog.value?.close()
  detail.value = null
}
async function archiveCard(card: Card) {
  if (busy.value || !store.can('cards.delete')) return
  busy.value = true
  cardActionError.value = ''
  try {
    await request('/api/cards/' + card.id + '/archive', 'POST')
    closeCard()
    await store.refresh()
  } catch (error) {
    if (!detail.value) report(error)
    else
      cardActionError.value =
        error instanceof Error ? error.message : 'Не удалось архивировать карточку.'
    if (error instanceof HttpError && (error.status === 403 || error.status === 404)) syncBoard()
  } finally {
    busy.value = false
  }
}
watch(detailCard, (card) => {
  if (!card && detail.value) closeCard()
})
async function completeCard(card: Card, completed: boolean) {
  if (!store.can('cards.edit')) return
  await run(async () => {
    await request('/api/columns/' + card.column_id + '/cards/' + card.id, 'PATCH', { completed })
    await store.refresh()
  })
}
async function edit(
  kind: 'доска' | 'колонка' | 'карточка',
  path: string,
  item?: Summary,
  remove = false,
) {
  const boardId = kind === 'доска' && !item ? null : store.active?.id
  if (boardId === undefined) return
  const entry = { kind, path, boardId, id: item?.id, remove }
  if (!canSave(entry)) return
  editorReturnFocus = navigationOpen.value
    ? navigationToggle.value
    : settingsOpen.value
      ? settingsToggle.value
      : undefined
  closeNavigation()
  closeSettings()
  editor.value = entry
  template.value = null
  title.value = item?.title ?? ''
  description.value = (item as Card)?.description ?? ''
  wipLimit.value = (item as Column)?.wip_limit ?? ''
  await nextTick()
  dialog.value?.showModal()
  firstField.value?.focus()
}
function close() {
  if (dialog.value?.open) dialog.value.close()
  else clearEditor()
}
function clearEditor() {
  editor.value = null
  if (editorReturnFocus?.getClientRects().length) editorReturnFocus.focus()
  editorReturnFocus = undefined
}
function canSave(entry: NonNullable<typeof editor.value>) {
  if (entry.boardId === null) return true
  if (entry.boardId !== store.active?.id) return false
  if (entry.kind === 'доска')
    return entry.remove ? store.role === 'owner' : store.can('board.rename')
  if (entry.kind === 'колонка') {
    return store.can(entry.remove ? 'columns.delete' : entry.id ? 'columns.edit' : 'columns.create')
  }
  return store.can(entry.remove ? 'cards.delete' : entry.id ? 'cards.edit' : 'cards.create')
}
watch(
  () => store.can('cards.move'),
  (canMove) => {
    if (!canMove) endDrag()
  },
)
watch(
  () => editor.value && canSave(editor.value),
  (allowed) => {
    if (allowed === false) close()
  },
)
async function save() {
  const entry = editor.value
  if (!entry || !canSave(entry)) return
  await run(async () => {
    const path = entry.path + (entry.id ? '/' + entry.id : '')
    if (entry.kind === 'карточка' && !entry.id && !entry.remove && template.value) {
      await request(path + '/from-template', 'POST', { template_id: template.value.id })
      close()
      await store.refresh()
      return
    }
    const result = await request<Summary>(
      path,
      entry.remove ? 'DELETE' : entry.id ? 'PATCH' : 'POST',
      entry.remove
        ? undefined
        : {
            title: title.value.trim(),
            ...(entry.kind === 'карточка' ? { description: description.value.trim() || null } : {}),
            ...(entry.kind === 'колонка'
              ? { wip_limit: wipLimit.value === '' ? null : Number(wipLimit.value) }
              : {}),
          },
    )
    close()
    if (entry.kind === 'доска' && !entry.id) await select(result.id)
    else await store.refresh()
  })
}
function beginDrag(e: DragEvent, id: number) {
  if (busy.value || !store.can('cards.move')) {
    e.preventDefault()
    return
  }
  dragged.value = id
  if (e.dataTransfer) {
    e.dataTransfer.setData('text/plain', String(id))
    e.dataTransfer.effectAllowed = 'move'
  }
}
function insertionBefore(e: DragEvent, cards: Element | null) {
  if (!cards?.contains(e.target as Node)) return null

  for (const card of cards.querySelectorAll<HTMLElement>(':scope > article[data-card-id]')) {
    const id = Number(card.dataset.cardId)
    if (id === dragged.value) continue
    const bounds = card.getBoundingClientRect()
    if (e.clientY < bounds.top + bounds.height / 2) return id
  }
  return null
}
function allowDrop(e: DragEvent, columnId: number) {
  if (!store.can('cards.move') || dragged.value === null) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  const cards = (e.currentTarget as HTMLElement).querySelector('.lane-cards')
  const before = insertionBefore(e, cards)
  const endOffscreen =
    before === null && !!cards && cards.scrollTop + cards.clientHeight < cards.scrollHeight - 1
  if (
    insertion.value?.columnId !== columnId ||
    insertion.value.before !== before ||
    insertion.value.endOffscreen !== endOffscreen
  ) {
    insertion.value = { columnId, before, endOffscreen }
  }
}
function leaveDrop(e: DragEvent, columnId: number) {
  if (insertion.value?.columnId !== columnId) return
  const lane = e.currentTarget as HTMLElement
  if (!(e.relatedTarget instanceof Node) || !lane.contains(e.relatedTarget)) insertion.value = null
}
async function drop(e: DragEvent, column: Column) {
  const id = dragged.value
  const before = insertionBefore(e, (e.currentTarget as HTMLElement).querySelector('.lane-cards'))
  endDrag()
  if (id !== null) await moveCard(id, column, before)
}
async function moveCard(id: number, column: Column, before: number | null = null) {
  if (busy.value || !store.can('cards.move')) return
  message.value = ''
  try {
    await store.move(id, column, before)
  } catch (error) {
    report(error)
  }
}
const nouns = {
  доска: ['Новая доска', 'доску'],
  колонка: ['Новая колонка', 'колонку'],
  карточка: ['Новая карточка', 'карточку'],
}
</script>
<template>
  <div v-if="loading" class="waiting" role="status">Загрузка…</div>
  <main v-else-if="!user" class="login">
    <section class="poster">
      <div class="wordmark"><i /> TaskFlow</div>
      <div class="poster-art">
        <p>От идеи<br /><em>до запуска.</em></p>
        <div class="sample-tasks" aria-hidden="true">
          <span>Собрать идеи</span>
          <span>Подготовить макет</span>
          <span>Запустить проект</span>
        </div>
      </div>
      <span class="poster-caption">ДОСКА ДЛЯ КОМАНДНОЙ РАБОТЫ</span>
    </section>
    <section class="login-panel">
      <form @submit.prevent="authenticate">
        <p class="kicker">ЛИЧНОЕ ПРОСТРАНСТВО</p>
        <h1>{{ continueGithubLink ? 'Подключить GitHub' : register ? 'Регистрация' : 'Вход' }}</h1>
        <p v-if="continueGithubLink">
          На этот email уже зарегистрирован аккаунт. Введите его email и пароль, чтобы подключить
          GitHub и сохранить доступ к доскам.
        </p>
        <label v-if="register"
          >Имя<input v-model="name" autocomplete="name" required maxlength="255"
        /></label>
        <label
          >Электронная почта<input v-model="email" type="email" autocomplete="email" required
        /></label>
        <label
          >Пароль<input
            v-model="password"
            type="password"
            :autocomplete="register ? 'new-password' : 'current-password'"
            required
        /></label>
        <label v-if="register"
          >Повторите пароль<input
            v-model="confirm"
            type="password"
            autocomplete="new-password"
            required
        /></label>
        <p v-if="message" role="alert" class="error">{{ message }}</p>
        <button class="primary" :disabled="busy">
          {{
            continueGithubLink ? 'Войти и привязать GitHub' : register ? 'Создать аккаунт' : 'Войти'
          }}</button><a v-if="!continueGithubLink" class="secondary" href="/auth/github/redirect"
          >{{ register ? 'Зарегистрироваться через GitHub' : 'Войти через GitHub' }} ↗</a
        >
        <button type="button" class="text" @click="toggleRegister">
          {{
            continueGithubLink
              ? 'Вернуться ко входу'
              : register
                ? 'Уже есть аккаунт? Войти'
                : 'Создать аккаунт'
          }}
        </button>
      </form>
    </section>
  </main>
  <div v-else class="workspace">
    <aside
      class="workspace-sidebar"
      :class="{ 'is-open': navigationOpen }"
      @focusout="closeOnFocusExit($event, closeNavigation)"
      @keydown.esc="closeNavigation(true)"
    >
      <div class="wordmark mobile-wordmark"><i /> TaskFlow</div>
      <button
        ref="navigationToggle"
        type="button"
        class="nav-toggle"
        :aria-expanded="navigationOpen"
        aria-controls="workspace-navigation"
        @click="toggleNavigation"
      >
        Навигация
      </button>
      <nav id="workspace-navigation" class="sidebar-panel" aria-label="Рабочее пространство">
        <div class="wordmark sidebar-wordmark"><i /> TaskFlow</div>
        <button class="nav" @click="select(null).catch(report)">▦ &nbsp; Мои доски</button>
        <button
          class="nav"
          :aria-current="myTasks ? 'page' : undefined"
          @click="openMyTasks().catch(report)"
        >
          Мои задачи
        </button>
        <Inbox :key="user.id" :revision="realtimeRevision" @open="openInboxCard" />
        <div class="side-label">
          ДОСКИ <button title="Создать доску" @click="edit('доска', '/api/boards')">+</button>
        </div>
        <div class="sidebar-boards" role="region" aria-label="Список досок" tabindex="0">
          <button
            v-for="b in store.boards"
            :key="b.id"
            class="side-board"
            :class="{ chosen: b.id === store.selected }"
            :aria-current="b.id === store.selected ? 'page' : undefined"
            @click="select(b.id).catch(report)"
          >
            <span class="dot" />{{ b.title }}
          </button>
        </div>
        <details class="profile" @keydown.esc="closeDetails">
          <summary>
            <b>{{ user.name.slice(0, 1).toUpperCase() }}</b> {{ user.name }}
          </summary>
          <button @click="accountOpen = true">Настройки аккаунта</button>
          <button @click="logout">Выйти</button>
        </details>
      </nav>
    </aside>
    <main class="desk">
      <div v-if="message && !editor" class="error workspace-error" role="alert">
        {{ message }} <button aria-label="Закрыть" @click="message = ''">×</button>
      </div>
      <div
        v-if="myTasks"
        class="workspace-content"
        role="region"
        aria-label="Назначенные задачи"
        tabindex="0"
      >
        <MyTasks :revision="realtimeRevision" @open="openAssignedTask" />
      </div>
      <div
        v-else-if="!store.active"
        class="workspace-content"
        role="region"
        aria-label="Обзор досок"
        tabindex="0"
      >
        <div class="page-head">
          <div>
            <h1>Мои доски</h1>
          </div>
          <button class="primary" @click="edit('доска', '/api/boards')">＋ Создать доску</button>
        </div>
        <input
          v-if="store.boards.length"
          v-model="query"
          type="search"
          aria-label="Поиск досок"
          placeholder="Поиск досок"
          class="search"
        />
        <div v-if="visible.length" class="boards">
          <button
            v-for="(b, i) in visible"
            :key="b.id"
            class="board-tile"
            @click="select(b.id).catch(report)"
          >
            <span class="tile-art" :class="'art-' + (i % 3)"><i /><i /><i /></span
            ><strong>{{ b.title }}</strong
            ><span aria-hidden="true">↗</span>
          </button>
        </div>
        <div v-else class="empty">
          <h2>{{ query ? 'Доски не найдены' : 'Создайте первую доску' }}</h2>
          <p>
            {{
              query
                ? 'Попробуйте другое название.'
                : 'Добавьте колонки для этапов работы и карточки для задач.'
            }}
          </p>
        </div>
      </div>
      <template v-else>
        <header
          class="board-toolbar"
          @focusout="closeOnFocusExit($event, closeSettings)"
          @keydown.esc="closeSettings(true)"
        >
          <div class="board-title">
            <h1 :title="store.active.title">{{ store.active.title }}</h1>
            <p v-if="store.role === 'viewer'" class="board-readonly">Только просмотр</p>
            <p class="board-saving" role="status">{{ store.isSavingMoves ? 'Сохранение…' : '' }}</p>
          </div>
          <button
            ref="settingsToggle"
            type="button"
            class="board-settings-toggle"
            :aria-expanded="settingsOpen"
            aria-controls="board-settings"
            :aria-label="'Меню доски, текущий вид: ' + currentView"
            :aria-describedby="filtersActive ? 'board-filters-active' : undefined"
            @click="toggleSettings"
          >
            {{ currentView }}
            <span class="board-settings-chevron" aria-hidden="true"></span>
            <span v-if="filtersActive" class="filter-indicator" aria-hidden="true">{{
              activeFilterCount
            }}</span>
          </button>
          <div id="board-settings" class="board-settings" :class="{ 'is-open': settingsOpen }">
            <div class="board-controls">
              <div class="board-views" role="group" aria-label="Представление доски">
                <p class="board-section-label" aria-hidden="true">Вид</p>
                <button
                  v-for="option in views"
                  :key="option.id"
                  :aria-pressed="view === option.id"
                  @click="selectView(option.id)"
                >
                  {{ option.label }}
                </button>
              </div>
              <div class="board-management" role="group" aria-label="Управление доской">
                <p class="board-section-label" aria-hidden="true">Управление</p>
                <button
                  ref="filtersToggle"
                  type="button"
                  class="secondary board-filter-toggle"
                  :aria-expanded="filtersOpen"
                  aria-controls="board-filters"
                  :aria-describedby="filtersActive ? 'board-filters-active' : undefined"
                  @click="filtersOpen = !filtersOpen"
                  @keydown.esc="closeFilters"
                >
                  Фильтры
                  <span v-if="filtersActive" class="filter-indicator" aria-hidden="true">{{
                    activeFilterCount
                  }}</span>
                </button>
                <span v-if="filtersActive" id="board-filters-active" hidden>
                  Активных фильтров: {{ activeFilterCount }}
                </span>
                <div
                  id="board-filters"
                  class="board-filter-panel"
                  :hidden="!filtersOpen"
                  @keydown.esc="closeFilters"
                >
                  <BoardFilters
                    v-model="filters"
                    :user-id="user.id"
                    :members="filterMembers"
                    :labels="filterLabels"
                    :active="filtersActive"
                  />
                  <p v-if="memberError" class="error board-filters-status" role="status">
                    Не удалось загрузить имена исполнителей.
                    <button class="secondary" @click="membersRetry++">Повторить</button>
                  </p>
                </div>
                <div class="actions board-actions">
                  <BoardTeam
                    v-if="store.role"
                    :key="store.active.id"
                    :board="store.active"
                    :role="store.role"
                    @access-changed="syncAccess"
                    @opened="closeSettings()"
                    @closed="restoreSettingsFocus"
                  />
                  <BoardArchive
                    v-if="store.role"
                    :key="store.active.id"
                    :board-id="store.active.id"
                    :columns="store.active.columns"
                    :can-restore="store.can('cards.delete')"
                    :revision="realtimeRevision"
                    @changed="syncBoard"
                    @opened="closeSettings()"
                    @closed="restoreSettingsFocus"
                  />
                  <details
                    v-if="store.can('board.rename') || store.role === 'owner'"
                    @keydown.esc="closeDetails"
                  >
                    <summary aria-label="Действия с доской">
                      <span class="board-actions-icon" aria-hidden="true">•••</span>
                      <span class="board-actions-label">Действия с доской</span>
                    </summary>
                    <div class="menu" @click="closeActionMenu">
                      <button
                        v-if="store.can('board.rename')"
                        @click="edit('доска', '/api/boards', store.active)"
                      >
                        Переименовать доску</button
                      ><button
                        v-if="store.role === 'owner'"
                        @click="edit('доска', '/api/boards', store.active, true)"
                      >
                        Удалить доску
                      </button>
                    </div>
                  </details>
                  <button
                    v-if="store.can('columns.create')"
                    class="primary"
                    @click="edit('колонка', '/api/boards/' + store.active.id + '/columns')"
                  >
                    ＋ Колонка
                  </button>
                </div>
              </div>
            </div>
          </div>
        </header>
        <div
          class="board-content"
          :class="{ 'workspace-content': view !== 'board' }"
          :tabindex="view === 'board' ? undefined : 0"
          :role="view === 'board' ? undefined : 'region'"
          :aria-label="view === 'board' ? undefined : 'Содержимое доски'"
        >
          <div v-if="noFilterMatches" class="empty board-filter-empty">
            <h2>Карточки не найдены</h2>
            <button type="button" class="secondary" @click="resetBoardFilters">
              Сбросить фильтры
            </button>
          </div>
          <BoardViews
            v-if="view !== 'board'"
            v-show="!noFilterMatches"
            :key="store.active.id"
            :view="view"
            :columns="filteredColumns"
            :members="filterMembers"
            :can-complete="store.can('cards.edit')"
            :busy="busy"
            @open="openCard"
            @complete="completeCard"
          />
          <div
            v-else-if="!noFilterMatches"
            class="lanes"
            role="region"
            aria-label="Колонки доски"
            tabindex="0"
          >
            <section
              v-for="(col, i) in store.active.columns"
              :key="col.id"
              class="lane"
              :class="'lane-' + (i % 3)"
              @dragover="allowDrop($event, col.id)"
              @dragleave="leaveDrop($event, col.id)"
              @drop.prevent="drop($event, col)"
            >
              <div class="lane-head">
                <span class="dot" />
                <h2 :title="col.title">{{ col.title }}</h2>
                <details
                  v-if="col.wip_limit && col.cards.length > col.wip_limit"
                  class="wip-warning"
                  @keydown.esc="closeDetails"
                >
                  <summary
                    class="wip-count wip-exceeded"
                    :aria-label="`Лимит превышен. Карточек — ${col.cards.length}, лимит — ${col.wip_limit}`"
                  >
                    <span
                      ><span aria-hidden="true">⚠ </span>{{ col.cards.length }}/{{
                        col.wip_limit
                      }}</span
                    >
                  </summary>
                  <p class="menu wip-explanation">
                    Лимит превышен. В колонке — {{ col.cards.length }}, допустимо —
                    {{ col.wip_limit }}.
                  </p>
                </details>
                <small v-else-if="col.wip_limit" class="wip-count">
                  {{ col.cards.length }} из {{ col.wip_limit }}
                </small>
                <small v-else>{{ col.cards.length }}</small>
                <details
                  v-if="store.can('columns.edit') || store.can('columns.delete')"
                  @keydown.esc="closeDetails"
                >
                  <summary :aria-label="'Действия с колонкой ' + col.title">•••</summary>
                  <div class="menu" @click="closeActionMenu">
                    <button
                      v-if="store.can('columns.edit')"
                      @click="edit('колонка', '/api/boards/' + store.active.id + '/columns', col)"
                    >
                      Настройки колонки</button
                    ><button
                      v-if="store.can('columns.delete')"
                      @click="
                        edit('колонка', '/api/boards/' + store.active.id + '/columns', col, true)
                      "
                    >
                      Удалить колонку
                    </button>
                  </div>
                </details>
              </div>
              <div
                class="lane-cards"
                role="region"
                :aria-label="'Карточки: ' + col.title"
                tabindex="0"
              >
                <article
                  v-for="card in filteredColumns[i]?.cards"
                  :key="card.id"
                  :data-card-id="card.id"
                  :draggable="!busy && store.can('cards.move')"
                  :class="{
                    'drop-before': insertion?.columnId === col.id && insertion.before === card.id,
                  }"
                  @dragstart="beginDrag($event, card.id)"
                  @dragend="endDrag"
                >
                  <button
                    :id="'board-card-' + card.id"
                    class="card-body"
                    :aria-label="card.title"
                    @click="openCard(card)"
                  >
                    <strong>{{ card.title }}</strong>
                    <span v-if="card.blocked" class="blocked-note">Заблокировано</span>
                    <CardPriority :value="card.priority" />
                    <span v-if="card.description" class="card-description">{{
                      card.description
                    }}</span>
                    <span v-if="card.labels.length" class="card-meta-labels">
                      <span v-for="label in card.labels" :key="label.name">
                        <i :style="{ background: label.color }" aria-hidden="true" />{{
                          label.name
                        }}
                      </span>
                    </span>
                    <small v-if="card.completed" class="card-status">Выполнено</small>
                    <time v-if="card.due_date" class="card-status" :datetime="card.due_date">
                      Срок {{ card.due_date.split('-').reverse().join('.') }}
                    </time>
                  </button>
                  <details
                    v-if="store.can('cards.delete') || store.can('cards.move')"
                    @keydown.esc="closeDetails"
                  >
                    <summary :aria-label="'Действия с карточкой ' + card.title">•••</summary>
                    <div class="menu" @click="closeActionMenu">
                      <button
                        v-if="store.can('cards.move')"
                        type="button"
                        :disabled="busy"
                        aria-haspopup="dialog"
                        @click="openQuickAction('move', card, $event)"
                      >
                        Переместить…
                      </button>
                      <hr
                        v-if="store.can('cards.move') && store.can('cards.delete')"
                        class="card-menu-divider"
                      />
                      <button
                        v-if="store.can('cards.delete')"
                        :disabled="busy"
                        @click="archiveCard(card)"
                      >
                        Архивировать карточку
                      </button>
                      <button
                        v-if="store.can('cards.delete')"
                        @click="edit('карточка', '/api/columns/' + col.id + '/cards', card, true)"
                      >
                        Удалить карточку
                      </button>
                    </div>
                  </details>
                  <div v-if="card.assignee_ids.length" class="board-card-assignees">
                    <span
                      class="board-card-person"
                      :title="assigneeLabels.get(card.assignee_ids[0])?.name"
                    >
                      <span class="board-card-initials" aria-hidden="true">{{
                        assigneeLabels.get(card.assignee_ids[0])?.initials
                      }}</span>
                      <span class="board-card-person-name">{{
                        assigneeLabels.get(card.assignee_ids[0])?.short
                      }}</span>
                    </span>
                    <button
                      v-if="card.assignee_ids.length > 1"
                      type="button"
                      class="board-card-assignees-more"
                      aria-label="Все исполнители"
                      :aria-describedby="'board-card-' + card.id"
                      aria-haspopup="dialog"
                      @click="openQuickAction('assignees', card, $event)"
                    >
                      +{{ card.assignee_ids.length - 1 }}
                    </button>
                  </div>
                </article>
                <div
                  v-if="
                    insertion?.columnId === col.id &&
                    insertion.before === null &&
                    !insertion.endOffscreen
                  "
                  class="drop-line"
                  aria-hidden="true"
                />
              </div>
              <div
                v-if="insertion?.columnId === col.id && insertion.endOffscreen"
                class="drop-line drop-line-offscreen"
                aria-hidden="true"
              />
              <button
                v-if="store.can('cards.create')"
                class="add-card"
                @click="edit('карточка', '/api/columns/' + col.id + '/cards')"
              >
                ＋ Добавить карточку
              </button>
            </section>
            <div v-if="!store.active.columns.length" class="empty">
              <h2>
                {{
                  store.can('columns.create')
                    ? 'Добавьте первую колонку'
                    : 'На доске пока нет колонок'
                }}
              </h2>
              <p v-if="store.can('columns.create')">Каждая колонка обозначает этап работы.</p>
            </div>
          </div>
        </div>
      </template>
    </main>
    <AccountSettings
      v-if="accountOpen"
      :notice="accountNotice"
      :linked="accountLinked"
      @close="closeAccount"
      @saved="updateAccount"
    />
    <dialog
      ref="quickDialog"
      class="card-quick-dialog"
      aria-labelledby="card-quick-title"
      aria-describedby="card-quick-description"
      @close="finishQuickAction"
    >
      <template v-if="quickAction && quickCard">
        <div class="card-quick-dialog-head">
          <h2 id="card-quick-title">
            {{ quickAction.kind === 'move' ? 'Переместить карточку' : 'Исполнители' }}
          </h2>
          <button
            type="button"
            class="secondary"
            aria-label="Закрыть"
            autofocus
            @click="quickDialog?.close()"
          >
            ×
          </button>
        </div>
        <p id="card-quick-description">{{ quickCard.title }}</p>
        <ul v-if="quickAction.kind === 'assignees'" class="card-quick-list">
          <li v-for="id in quickCard.assignee_ids" :key="id" class="board-card-person">
            <span class="board-card-initials" aria-hidden="true">{{
              assigneeLabels.get(id)?.initials
            }}</span>
            <span>{{ assigneeLabels.get(id)?.name }}</span>
          </li>
        </ul>
        <ul v-else class="card-quick-list">
          <li v-for="dest in store.active?.columns" :key="dest.id">
            <button
              type="button"
              class="secondary card-move-option"
              :aria-current="dest.id === quickCard.column_id ? 'true' : undefined"
              :disabled="
                busy ||
                (dest.id === quickCard.column_id &&
                  dest.cards[dest.cards.length - 1]?.id === quickCard.id)
              "
              @click="chooseColumn(quickCard, dest)"
            >
              <span>{{ dest.title }}</span>
              <small v-if="dest.id === quickCard.column_id">
                {{
                  dest.cards[dest.cards.length - 1]?.id === quickCard.id
                    ? 'Текущая'
                    : 'Текущая · В конец'
                }}
              </small>
            </button>
          </li>
        </ul>
      </template>
    </dialog>
    <dialog
      ref="detailDialog"
      class="card-dialog"
      aria-labelledby="card-dialog-title"
      @close="detail = null"
    >
      <div v-if="detail && detailCard">
        <div class="card-dialog-head">
          <h2 id="card-dialog-title">{{ detailCard.title }}</h2>
          <div class="card-dialog-actions">
            <button
              v-if="store.can('cards.delete')"
              type="button"
              class="secondary"
              aria-label="Архивировать карточку"
              :disabled="busy"
              @click="archiveCard(detailCard)"
            >
              В архив
            </button>
            <button
              type="button"
              class="secondary"
              aria-label="Закрыть карточку"
              @click="closeCard"
            >
              ×
            </button>
          </div>
        </div>
        <p v-if="cardActionError" class="error card-action-error" role="alert">
          {{ cardActionError }}
        </p>
      </div>
      <CardDetails
        v-if="detail && detailCard"
        :key="detailCard.id"
        :card="detailCard"
        :columns="store.active?.columns"
        :board-id="detail.boardId"
        :user-id="user.id"
        :can-edit="store.can('cards.edit')"
        :can-comment="store.can('cards.comment')"
        :can-attach="store.can('cards.attach')"
        @changed="syncBoard"
      >
        <template v-if="store.can('cards.create')" #template="{ dirty }">
          <SaveCardTemplate
            :board-id="detail.boardId"
            :card-id="detailCard.id"
            :title="detailCard.title"
            :dirty="dirty"
          />
        </template>
      </CardDetails>
    </dialog>
    <dialog ref="dialog" @close="clearEditor">
      <form v-if="editor" @submit.prevent="save">
        <p class="kicker">{{ editor.kind.toUpperCase() }}</p>
        <h2>
          {{
            editor.remove
              ? 'Удалить ' + nouns[editor.kind][1] + '?'
              : editor.id
                ? 'Редактировать ' + nouns[editor.kind][1]
                : nouns[editor.kind][0]
          }}
        </h2>
        <template v-if="!editor.remove">
          <CardTemplatePicker
            v-if="editor.kind === 'карточка' && !editor.id && editor.boardId !== null"
            :board-id="editor.boardId"
            @select="template = $event"
          />
          <template v-if="template">
            <p>
              <strong>{{ template.title }}</strong>
            </p>
            <p v-if="template.description">{{ template.description }}</p>
          </template>
          <template v-else>
            <label
              >Название<input ref="firstField" v-model="title" required maxlength="255"
            /></label>
            <label v-if="editor.kind === 'карточка'">
              Описание<textarea v-model="description" maxlength="10000" rows="4" />
            </label>
            <label v-if="editor.kind === 'колонка'">
              Лимит задач в работе (WIP)
              <input
                v-model.number="wipLimit"
                type="number"
                min="1"
                max="2147483647"
                step="1"
                placeholder="Без лимита"
              />
            </label>
          </template>
        </template>
        <p v-else>
          «{{ title }}» будет удалена{{ editor.kind === 'карточка' ? '' : ' вместе с содержимым' }}.
        </p>
        <p v-if="message" class="error" role="alert">{{ message }}</p>
        <div class="actions">
          <button type="button" class="secondary" @click="close">Отмена</button
          ><button
            class="primary"
            :disabled="busy || (!editor.remove && !template && !title.trim())"
          >
            {{ editor.remove ? 'Удалить' : 'Сохранить' }}
          </button>
        </div>
      </form>
    </dialog>
  </div>
</template>

<style scoped>
.card-dialog-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.card-dialog-actions .secondary {
  white-space: nowrap;
}

.card-action-error {
  margin: 0 12px 8px;
}

.lane-head h2 {
  min-width: 0;
}

.nav[aria-current='page'] {
  background: #31574b;
}
</style>
