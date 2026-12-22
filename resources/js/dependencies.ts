import type { Card } from './board'

// Exclude the card and every task that already depends on it, even indirectly.
export function downstream(cards: Card[], id: number) {
  const dependents = new Map<number, number[]>()
  for (const card of cards) {
    for (const parent of card.dependency_ids ?? []) {
      if (!dependents.has(parent)) dependents.set(parent, [])
      dependents.get(parent)!.push(card.id)
    }
  }
  const excluded = new Set([id])
  for (const current of excluded) {
    for (const child of dependents.get(current) ?? []) excluded.add(child)
  }
  return excluded
}
