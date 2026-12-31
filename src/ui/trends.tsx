import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { nutrients, shiftCivilDate, type Nutrient, type ProfileInsights } from '../contracts'
import { fmt, labels, pretty, unit } from './common'
import { Choice, Select } from './select'
import './trends.css'

type Days = NonNullable<ProfileInsights['consumption']>

function point(day: Days[number] | undefined, metric: Nutrient) {
  const raw = metric === 'water' ? day?.water : day?.actual.values[metric]
  const incomplete = metric !== 'water' && day?.actual.incomplete.includes(metric)
  if (raw == null) return { state: incomplete ? 'unknown' : 'empty', value: null }
  return { state: incomplete ? 'partial' : Number(raw) === 0 ? 'zero' : 'known', value: Number(raw) }
}

function quantity(value: number, metric: Nutrient) {
  const rounded = fmt(String(value), 1)
  return `${value > 0 && rounded === '0' ? 'Moins de 0,1' : rounded} ${unit(metric)}`
}

export function ConsumptionChart({ days, to }: { days: Days; to: string }) {
  const [period, setPeriod] = useState(30)
  const [metric, setMetric] = useState<Nutrient>('kcal')
  const [offset, setOffset] = useState(0)
  const byDate = new Map(days.map((day) => [day.date, day]))
  const series = Array.from({ length: period }, (_, i) => shiftCivilDate(to, i + 1 - period))
    .filter((date) => date !== null)
    .map((date) => ({ date, ...point(byDate.get(date), metric) }))
  const last = series.length - 1
  const index = last - offset
  const selected = series[index]!
  const peak = Math.max(...series.map(({ value }) => value ?? 0))
  const detail =
    selected.value === null
      ? selected.state === 'unknown'
        ? 'Apport inconnu'
        : 'Non renseigné'
      : quantity(selected.value, metric) + (selected.state === 'partial' ? ' (partiel)' : '')
  const legend = [
    ['empty', 'Non renseigné'],
    ['unknown', 'Inconnu'],
    ['partial', 'Partiel'],
    ['zero', 'Zéro'],
  ] as const
  return (
    <section className="consumption" aria-labelledby="consommation" data-testid="consumption-chart">
      <h3 id="consommation" tabIndex={-1}>
        Évolution des apports consommés
      </h3>
      <div className="consumption-controls">
        <Select
          aria-label="Apport affiché"
          value={metric}
          onValueChange={(value) => {
            const next = nutrients.find((n) => n === value)
            if (next) setMetric(next)
          }}
        >
          {nutrients.map((n) => (
            <Choice key={n} value={n}>
              {labels[n]} ({unit(n)})
            </Choice>
          ))}
        </Select>
        <div role="group" aria-label="Période">
          {[30, 90].map((length) => (
            <button
              key={length}
              aria-pressed={period === length}
              onClick={() => {
                setPeriod(length)
                if (offset >= length) setOffset(0)
              }}
            >
              {length} jours
            </button>
          ))}
        </div>
      </div>
      {series.every(({ state }) => state === 'empty') ? (
        <p role="status">
          {labels[metric]} : aucune saisie du {pretty(series[0]!.date)} au {pretty(to)}.
        </p>
      ) : (
        <>
          <div className="consumption-detail">
            <button aria-label="Point précédent" disabled={index === 0} onClick={() => setOffset(offset + 1)}>
              <ChevronLeft aria-hidden />
            </button>
            <output>
              {pretty(selected.date)} {selected.date.slice(0, 4)}
              <strong>{detail}</strong>
            </output>
            <button aria-label="Point suivant" disabled={!offset} onClick={() => setOffset(offset - 1)}>
              <ChevronRight aria-hidden />
            </button>
          </div>
          {peak > 0 && <p className="consumption-scale">Maximum observé : {quantity(peak, metric)}</p>}
          <div className="consumption-plot">
            {series.map(({ date, state, value }, i) => (
              <span key={date} data-date={date} data-state={state} data-selected={i === index} aria-hidden>
                <i style={{ height: value ? `${(100 * value) / peak}%` : undefined }} />
              </span>
            ))}
            <input
              type="range"
              aria-label={`Jour · ${labels[metric]}`}
              min={0}
              max={last}
              value={index}
              aria-valuetext={`${pretty(selected.date)} ${selected.date.slice(0, 4)}, ${detail}`}
              style={{ '--slot': `${100 / series.length}%` } as React.CSSProperties}
              onChange={(event) => setOffset(last - event.currentTarget.valueAsNumber)}
            />
          </div>
          <div className="consumption-dates">
            <span>{pretty(series[0]!.date)}</span>
            <span>{pretty(to)}</span>
          </div>
          <div className="consumption-key">
            {legend.map(
              ([state, label]) =>
                series.some((day) => day.state === state) && (
                  <span key={state} data-state={state}>
                    <i />
                    {label}
                  </span>
                ),
            )}
          </div>
        </>
      )}
    </section>
  )
}
