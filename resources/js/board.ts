import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import { HttpError, request } from './api'
import { gap } from './ordering'

export interface Summary {
  id: number
  title: string
}
export const priorityLabels = { high: 'Высокий', medium: 'Средний', low: 'Низкий' } as const
export type Priority = keyof typeof priorityLabels

export interface Card extends Summary {
  dependency_ids?: number[]
  blocked?: boolean
  priority?: Priority | null
  column_id: number
  description: string | null
  position: number
  start_date: string | null
  due_date: string | null
  completed: boolean
  labels: CardLabel[]
  assignee_ids: number[]
  checklists: CardChecklist[]
}
export interface CardLabel {
  name: string
  color: string
}
export interface CardChecklist {
  id: string
  title: string
  items: { id: string; title: string; completed: boolean }[]
}
export interface Column extends Summary {
  cards: Card[]
  wip_limit?: number | null
}
export const permissionLabels = {
  'board.rename': 'Переименовывать доску',
  'columns.create': 'Создавать колонки',
  'columns.edit': 'Переименовывать колонки',
  'columns.delete': 'Удалять колонки вместе с карточками',
  'cards.create': 'Создавать карточки',
  'cards.edit': 'Редактировать карточки и их содержимое',
  'cards.move': 'Перемещать карточки',
  'cards.delete': 'Удалять карточки',
  'cards.comment': 'Добавлять комментарии',
  'cards.attach': 'Управлять вложениями',
} as const
export type Permission = keyof typeof permissionLabels
export type BoardRole = 'owner' | 'editor' | 'viewer' | `custom-${number}`
export interface CustomRole {
  key: `custom-${number}`
  id: number
  name: string
  permissions: Permission[]
}
export type MemberRole = Exclude<BoardRole, 'owner'>
export interface BoardSummary extends Summary {
  permissions?: Permission[]
  role: BoardRole
}
export interface Board extends BoardSummary {
  columns: Column[]
}
export interface User {
  id: number
  email: string
  name: string
}
export interface BoardMember extends User {
  role: BoardRole
}

interface CardMove {
  boardId: number
  cardId: number
  columnId: number
  before: number | null
}

function placeCard(board: Board, move: CardMove, saved?: Card): Board {
  const source = board.columns.find(({ cards }) => cards.some(({ id }) => id === move.cardId))
  const target = board.columns.find(({ id }) => id === move.columnId)
  const card = source?.cards.find(({ id }) => id === move.cardId)
  if (!source || !target || !card) return board

  const cards = target.cards.filter(({ id }) => id !== move.cardId)
  const index = cards.findIndex(({ id }) => id === move.before)
  if (move.before !== null && index === -1) return board
  cards.splice(
    move.before === null ? cards.length : index,
    0,
    saved ?? {
      ...card,
      column_id: target.id,
    },
  )
  return {
    ...board,
    columns: board.columns.map((column) => {
      if (column === target) return { ...column, cards }
      if (column === source)
        return { ...column, cards: column.cards.filter(({ id }) => id !== move.cardId) }
      return column
    }),
  }
}

export const useBoard = defineStore('workspace', () => {
  const boards = ref<BoardSummary[]>([])
  const snapshot = ref<Board | null>(null)
  const pendingMoves = shallowRef<CardMove[]>([])
  const active = computed(() => {
    let board = snapshot.value
    if (!board) return null
    for (const move of pendingMoves.value) {
      if (move.boardId === board.id) board = placeCard(board, move)
    }
    return board
  })
  const selected = ref<number | null>(null)
  const isSavingMoves = computed(() =>
    pendingMoves.value.some(({ boardId }) => boardId === selected.value),
  )
  const summary = computed(() => boards.value.find((board) => board.id === selected.value))
  const role = computed(() => {
    const board = active.value
    if (!board || board.id !== selected.value || !summary.value) return null
    return summary.value.role === board.role ? board.role : 'viewer'
  })

  function grants(board: BoardSummary, permission: Permission) {
    return (
      board.permissions?.includes(permission) ?? (board.role === 'owner' || board.role === 'editor')
    )
  }

  function can(permission: Permission) {
    const board = active.value
    return (
      !!board &&
      board.id === selected.value &&
      !!summary.value &&
      grants(summary.value, permission) &&
      grants(board, permission)
    )
  }
  const canEdit = computed(() => can('cards.edit'))
  let version = 0
  let latestRefresh: Promise<void> | undefined
  let lastMove: Promise<void> | undefined
  async function loadBoards() {
    const seq = ++version
    const list = await request<BoardSummary[]>('/api/boards')
    if (seq !== version) return
    boards.value = list
    const current = selected.value
    if (!current || !list.some((b) => b.id === current)) {
      selected.value = null
      snapshot.value = null
      return
    }
    try {
      const board = await request<Board>('/api/boards/' + current)
      if (seq === version) snapshot.value = board
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 404)) throw e
      if (seq === version) {
        selected.value = null
        snapshot.value = null
        await refresh()
      }
    }
  }
  function refresh() {
    latestRefresh = loadBoards()
    return latestRefresh
  }
  async function select(id: number | null) {
    selected.value = id
    if (snapshot.value?.id !== id) snapshot.value = null
    let pending = refresh()
    await pending
    while (selected.value === id && latestRefresh && latestRefresh !== pending) {
      pending = latestRefresh
      await pending
    }
  }
  function reset() {
    version++
    latestRefresh = undefined
    pendingMoves.value = []
    lastMove = undefined
    snapshot.value = null
    selected.value = null
    boards.value = []
  }
  function removeMove(intent: CardMove) {
    pendingMoves.value = pendingMoves.value.filter((move) => move !== intent)
  }
  async function saveMove(intent: CardMove) {
    if (!pendingMoves.value.includes(intent)) return
    const { boardId, cardId, columnId, before } = intent
    try {
      const board =
        snapshot.value?.id === boardId
          ? snapshot.value
          : await request<Board>('/api/boards/' + boardId)
      if (!pendingMoves.value.includes(intent)) return
      const target = board.columns.find(({ id }) => id === columnId)
      if (!target || !board.columns.some(({ cards }) => cards.some(({ id }) => id === cardId))) {
        throw new HttpError(409, 'Порядок изменился.')
      }
      const saved = await request<Card>('/api/cards/' + cardId + '/move', 'POST', {
        column_id: columnId,
        ...gap(
          target.cards.map(({ id }) => id),
          cardId,
          before,
        ),
      })
      if (!pendingMoves.value.includes(intent)) return
      if (snapshot.value?.id === boardId) snapshot.value = placeCard(snapshot.value, intent, saved)
    } catch (error) {
      if (!pendingMoves.value.includes(intent)) return
      removeMove(intent)
      if (selected.value === boardId) await refresh().catch(() => {})
      throw error
    }
    removeMove(intent)
    if (selected.value === boardId) await refresh()
  }
  async function move(id: number, column: Column, before: number | null) {
    const board = active.value
    if (!board || !can('cards.move') || before === id) return
    const intent = { boardId: board.id, cardId: id, columnId: column.id, before }
    if (placeCard(board, intent) === board) return
    pendingMoves.value = [...pendingMoves.value, intent]
    const work = lastMove ? lastMove.catch(() => {}).then(() => saveMove(intent)) : saveMove(intent)
    lastMove = work
    try {
      await work
    } finally {
      if (lastMove === work) lastMove = undefined
    }
  }
  return {
    active,
    boards,
    selected,
    role,
    can,
    canEdit,
    refresh,
    select,
    reset,
    move,
    isSavingMoves,
  }
})
