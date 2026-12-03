import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { HttpError, request } from './api'
import { useBoard, type Card } from './board'

vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  request: vi.fn(),
}))
const api = vi.mocked(request)
const summary = { id: 1, title: 'Work', role: 'owner' as const }
const snapshot = { ...summary, columns: [{ id: 2, title: 'Queue', cards: [] }] }
const card: Card = {
  id: 7,
  title: 'Moving',
  column_id: 2,
  description: null,
  position: 1024,
  start_date: null,
  due_date: null,
  completed: false,
  labels: [],
  assignee_ids: [],
  checklists: [],
}
const neighbor = { ...card, id: 8, title: 'Neighbor', column_id: 3 }
const another = { ...card, id: 9, title: 'Another', position: 2048 }
const board = {
  ...summary,
  columns: [
    { ...snapshot.columns[0], cards: [card] },
    { id: 3, title: 'Done', cards: [neighbor] },
  ],
}
const moved = { ...card, column_id: 3, position: 0 }
const saved = {
  ...board,
  columns: [
    { ...board.columns[0], cards: [] },
    { ...board.columns[1], cards: [moved, neighbor] },
  ],
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
beforeEach(() => {
  setActivePinia(createPinia())
  api.mockReset()
})
describe('workspace store', () => {
  it('moves immediately, keeps the preview through realtime refresh, and uses the saved order', async () => {
    api.mockResolvedValueOnce([summary]).mockResolvedValueOnce(board)
    const store = useBoard()
    await store.select(1)
    const post = deferred<Card>()
    api.mockReturnValueOnce(post.promise)
    const promise = store.move(7, board.columns[1], 8)
    expect(store.active?.columns[0].cards).toEqual([])
    expect(store.active?.columns[1].cards.map(({ id }) => id)).toEqual([7, 8])
    expect(api).toHaveBeenCalledWith('/api/cards/7/move', 'POST', {
      column_id: 3,
      previous_card_id: null,
      next_card_id: 8,
    })
    api.mockResolvedValueOnce([summary]).mockResolvedValueOnce(board)
    await store.refresh()
    expect(store.active?.columns[1].cards.map(({ id }) => id)).toEqual([7, 8])

    const refreshed = deferred<typeof saved>()
    api.mockResolvedValueOnce([summary]).mockReturnValueOnce(refreshed.promise)
    post.resolve(moved)
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(7))
    expect(store.active).toEqual(saved)
    refreshed.resolve(saved)
    await promise
    expect(store.active).toEqual(saved)
  })
  it('rolls back immediately on conflict even if the recovery request is slow or fails', async () => {
    const store = useBoard()
    api.mockResolvedValueOnce([summary]).mockResolvedValueOnce(board)
    await store.select(1)
    const post = deferred<Card>()
    const refresh = deferred<typeof board>()
    api
      .mockReturnValueOnce(post.promise)
      .mockResolvedValueOnce([summary])
      .mockReturnValueOnce(refresh.promise)
    const promise = store.move(7, board.columns[1], null)
    expect(store.active?.columns[1].cards.map(({ id }) => id)).toEqual([8, 7])
    post.reject(new HttpError(409, 'stale'))
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(5))
    expect(store.active).toEqual(board)
    refresh.reject(new Error('offline'))
    await expect(promise).rejects.toThrow('stale')
  })
  it('reorders a card within its column while the request is pending', async () => {
    const store = useBoard()
    const before = { ...snapshot.columns[0], cards: [card, another] }
    const after = { ...before, cards: [another, { ...card, position: 3072 }] }
    api.mockResolvedValueOnce([summary]).mockResolvedValueOnce({ ...summary, columns: [before] })
    await store.select(1)
    const post = deferred<Card>()
    api.mockReturnValueOnce(post.promise)
    const promise = store.move(7, before, null)
    expect(store.active?.columns[0].cards.map(({ id }) => id)).toEqual([9, 7])
    expect(api).toHaveBeenLastCalledWith('/api/cards/7/move', 'POST', {
      column_id: 2,
      previous_card_id: 9,
      next_card_id: null,
    })
    api.mockResolvedValueOnce([summary]).mockResolvedValueOnce({ ...summary, columns: [after] })
    post.resolve(after.cards[1])
    await promise
    expect(store.active?.columns[0].cards).toEqual(after.cards)
  })
  it('previews two quick moves and saves them in order with the new neighbors', async () => {
    const initial = {
      ...board,
      columns: [{ ...board.columns[0], cards: [card, another] }, board.columns[1]],
    }
    const afterFirst = {
      ...saved,
      columns: [{ ...board.columns[0], cards: [another] }, saved.columns[1]],
    }
    const secondCard = { ...another, column_id: 3, position: -1024 }
    const final = {
      ...saved,
      columns: [saved.columns[0], { ...saved.columns[1], cards: [secondCard, moved, neighbor] }],
    }
    const firstPost = deferred<Card>()
    const secondPost = deferred<Card>()
    api.mockResolvedValueOnce([summary]).mockResolvedValueOnce(initial)
    const store = useBoard()
    await store.select(1)
    api
      .mockReturnValueOnce(firstPost.promise)
      .mockResolvedValueOnce([summary])
      .mockResolvedValueOnce(afterFirst)
      .mockReturnValueOnce(secondPost.promise)
      .mockResolvedValueOnce([summary])
      .mockResolvedValueOnce(final)

    const first = store.move(card.id, initial.columns[1], neighbor.id)
    const second = store.move(another.id, initial.columns[1], card.id)
    expect(store.isSavingMoves).toBe(true)
    expect(store.active?.columns[0].cards).toEqual([])
    expect(store.active?.columns[1].cards.map(({ id }) => id)).toEqual([9, 7, 8])
    expect(api.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(1)

    firstPost.resolve(moved)
    await first
    await vi.waitFor(() =>
      expect(api).toHaveBeenCalledWith('/api/cards/9/move', 'POST', {
        column_id: 3,
        previous_card_id: null,
        next_card_id: 7,
      }),
    )
    expect(store.active?.columns[1].cards.map(({ id }) => id)).toEqual([9, 7, 8])
    expect(store.isSavingMoves).toBe(true)
    secondPost.resolve(secondCard)
    await second
    expect(store.active).toEqual(final)
    expect(store.isSavingMoves).toBe(false)
  })
  it('recalculates the next move after a conflict and keeps saving the queue', async () => {
    const firstPost = deferred<Card>()
    const secondPost = deferred<Card>()
    const secondCard = { ...neighbor, column_id: 2, position: 2048 }
    const final = {
      ...board,
      columns: [
        { ...board.columns[0], cards: [card, secondCard] },
        { ...board.columns[1], cards: [] },
      ],
    }
    api.mockResolvedValueOnce([summary]).mockResolvedValueOnce(board)
    const store = useBoard()
    await store.select(1)
    api
      .mockReturnValueOnce(firstPost.promise)
      .mockResolvedValueOnce([summary])
      .mockResolvedValueOnce(board)
      .mockReturnValueOnce(secondPost.promise)
      .mockResolvedValueOnce([summary])
      .mockResolvedValueOnce(final)

    const first = store.move(card.id, board.columns[1], null)
    const second = store.move(neighbor.id, board.columns[0], null)
    expect(store.active?.columns[0].cards.map(({ id }) => id)).toEqual([8])
    firstPost.reject(new HttpError(409, 'stale'))
    await expect(first).rejects.toThrow('stale')
    await vi.waitFor(() =>
      expect(api).toHaveBeenCalledWith('/api/cards/8/move', 'POST', {
        column_id: 2,
        previous_card_id: 7,
        next_card_id: null,
      }),
    )
    expect(store.active?.columns[0].cards.map(({ id }) => id)).toEqual([7, 8])
    secondPost.resolve(secondCard)
    await second
    expect(store.active).toEqual(final)
  })
  it('checks each grant of a custom role before moving cards', async () => {
    const member = { ...summary, role: 'custom-42', permissions: ['cards.comment'] }
    api.mockResolvedValueOnce([member]).mockResolvedValueOnce({ ...snapshot, ...member })
    const store = useBoard()
    await store.select(1)
    expect(store.role).toBe('custom-42')
    expect(store.can('cards.comment')).toBe(true)
    expect(store.can('cards.edit')).toBe(false)
    await store.move(7, snapshot.columns[0], null)
    expect(api.mock.calls.some(([url]) => url.endsWith('/move'))).toBe(false)
  })
  it('clears an open board deleted on another device', async () => {
    const store = useBoard()
    api.mockResolvedValueOnce([summary]).mockResolvedValueOnce(snapshot)
    await store.select(1)
    api.mockResolvedValueOnce([])
    await store.refresh()
    expect(store.active).toBeNull()
  })
  it('blocks moves as soon as the list reports a role downgrade', async () => {
    const store = useBoard()
    api.mockResolvedValueOnce([summary]).mockResolvedValueOnce(snapshot)
    await store.select(1)
    let finish!: (value: unknown) => void
    api.mockResolvedValueOnce([{ ...summary, role: 'viewer' }]).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )

    const refresh = store.refresh()
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    await store.move(7, snapshot.columns[0], null)

    expect(api.mock.calls.some(([url]) => url.endsWith('/move'))).toBe(false)
    finish({ ...snapshot, role: 'viewer' })
    await refresh
  })
  it('discards a delayed snapshot from a previous selection', async () => {
    let finish!: (value: unknown) => void
    api.mockResolvedValueOnce([summary]).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const store = useBoard()
    const first = store.select(1)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    api.mockResolvedValueOnce([])
    await store.select(null)
    finish(snapshot)
    await first
    expect(store.active).toBeNull()
  })
  it('waits for the selected board from a simultaneous refresh before opening a linked card', async () => {
    let firstList!: (value: unknown) => void
    let latestSnapshot!: (value: unknown) => void
    api
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            firstList = resolve
          }),
      )
      .mockResolvedValueOnce([summary])
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            latestSnapshot = resolve
          }),
      )
    const store = useBoard()
    let opened = false
    const selection = store.select(1).then(() => {
      opened = true
    })
    const refresh = store.refresh()
    await vi.waitFor(() => expect(latestSnapshot).toBeTypeOf('function'))
    firstList([summary])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(opened).toBe(false)
    latestSnapshot(snapshot)
    await Promise.all([selection, refresh])
    expect(store.active).toEqual(snapshot)
  })
})
