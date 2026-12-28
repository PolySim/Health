import type { FormEvent, ReactNode } from 'react'
import type { Command, Feedback, Line, Nutrient, Total, View, Workspace } from '../contracts'

export type Props = {
  data: Workspace
  view: View
  page: string
  go: (page: string, view: View) => void
  send: (command: Command) => Promise<Feedback>
  signOut: () => void
  account: string
  settingsExtra?: ReactNode
}
export type Run = (
  command: Command,
  success?: (feedback: Feedback) => void,
  failure?: (message: string) => void,
) => void
export const labels = {
  kcal: 'Énergie',
  protein: 'Protéines',
  carbs: 'Glucides',
  fat: 'Lipides',
  fiber: 'Fibres',
  water: 'Eau',
}
export const unit = (key: Nutrient) => (key === 'water' ? 'ml' : key === 'kcal' ? 'kcal' : 'g')
export function fmt(value?: string | null, digits = 3) {
  return value == null || value === ''
    ? '—'
    : Number(value).toLocaleString('fr-FR', { maximumFractionDigits: digits })
}
export function amount(total: Total, key: Nutrient) {
  return fmt(total.values[key], key === 'kcal' ? 0 : 1) + (total.incomplete.includes(key) ? ' (partiel)' : '')
}
export const localDate = (date: string) => new Date(date + 'T12:00:00Z')
export const pretty = (date: string) =>
  localDate(date).toLocaleDateString('fr-FR', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })
export function shift(date: string, n: number) {
  const d = localDate(date)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
export const decimal = (s: string) => s.trim().replace(',', '.')
export const list = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
export function submit(fn: (get: (name: string) => string, form: HTMLFormElement) => void) {
  return (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const values = new FormData(e.currentTarget)
    fn((name) => String(values.get(name) ?? '').trim(), e.currentTarget)
  }
}
export function title(data: Workspace, l: Line) {
  return l.kind === 'recipe'
    ? data.recipes.find((r) => r.id === l.ref)?.name
    : data.foods.find((f) => f.id === l.ref)?.name
}
export function composition(data: Workspace, lines: Line[]) {
  return lines
    .map((l) => `${title(data, l) ?? 'Référence indisponible'} ${fmt(l.quantity)} ${l.unit}`)
    .join(' · ')
}
export const numeric = {
  inputMode: 'decimal',
  pattern: '[0-9]+([.,][0-9]+)?',
  title: 'Nombre positif, par exemple 12,5',
} as const
