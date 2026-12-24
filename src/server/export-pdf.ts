import { PDFDocument, rgb, StandardFonts } from 'pdf-lib'
import { nutrients, type Summary } from '../contracts'

const decimal = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1, useGrouping: false })
const labels = [
  'Énergie (kcal)',
  'Protéines (g)',
  'Glucides (g)',
  'Lipides (g)',
  'Fibres (g)',
  'Eau (ml)',
] as const
const number = (value: string | number | null | undefined) =>
  value == null ? '-' : decimal.format(Number(value))
const avg = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null)
const kcal = (day: Summary) => (day.actual.incomplete.includes('kcal') ? undefined : day.actual.values.kcal)

export async function makeProfilePdf({
  from,
  to,
  timezone,
  scoreVersion,
  summaries,
}: {
  from: string
  to: string
  timezone: string
  scoreVersion: string
  summaries: Summary[]
}) {
  const pdf = await PDFDocument.create({ updateMetadata: false })
  pdf.setTitle('Cadence - Bilan nutritionnel')
  pdf.setLanguage('fr-FR')
  const regular = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const pages = Math.ceil(summaries.length / 30) + 1
  const ink = rgb(0.12, 0.17, 0.23),
    muted = rgb(0.28, 0.34, 0.41),
    teal = rgb(0.04, 0.36, 0.35)
  const setup = (title: string, index: number) => {
    const page = pdf.addPage([595.28, 841.89])
    const text = (value: string, x: number, y: number, size = 11, heading = false) => {
      page.drawText(value, { x, y, size, font: heading ? bold : regular, color: heading ? teal : ink })
    }
    const rule = (y: number) =>
      page.drawLine({ start: { x: 42, y }, end: { x: 553, y }, color: rgb(0.83, 0.87, 0.87), thickness: 0.7 })
    page.drawText('CADENCE  /  DOSSIER PSEUDONYMISÉ', { x: 42, y: 792, size: 10, font: bold, color: muted })
    text(title, 42, 752, 26, true)
    text(`${from} au ${to}  |  ${timezone}`, 42, 725)
    rule(705)
    rule(51)
    text(`Source : Cadence   /   Méthode de calcul ${scoreVersion}`, 42, 31, 9)
    text(`${index} / ${pages}`, 510, 31, 9)
    return { text, rule }
  }
  const { text, rule } = setup('Bilan nutritionnel', 1)
  const first = Date.parse(`${from}T00:00:00Z`)
  const last = Date.parse(`${to}T00:00:00Z`)
  const periodDays = Math.round((last - first) / 86_400_000) + 1
  const middle = first + Math.ceil(periodDays / 2) * 86_400_000
  const closed = summaries.filter((day) => day.closed)
  const rated = summaries.flatMap((day) => (day.score === null ? [] : [day.score]))
  const complete = closed.flatMap((day) => {
    const energy = kcal(day)
    return energy === undefined ? [] : [{ day, energy: Number(energy) }]
  })
  const early = complete
    .filter(({ day }) => Date.parse(`${day.date}T00:00:00Z`) < middle)
    .map(({ energy }) => energy)
  const late = complete
    .filter(({ day }) => Date.parse(`${day.date}T00:00:00Z`) >= middle)
    .map(({ energy }) => energy)
  const typical = [...complete].sort((a, b) => a.energy - b.energy)[Math.floor((complete.length - 1) / 2)]

  text('Couverture et suivi', 42, 674, 15, true)
  text(
    `${summaries.length} / ${periodDays} jours avec bilan  |  ${closed.length} clôturés  |  ${rated.length} notés`,
    42,
    650,
  )
  text(`Note moyenne (jours notés) : ${number(avg(rated))} / 100`, 42, 628)
  text(
    `Couverture moyenne des cibles (jours avec bilan) : ${number(avg(summaries.map((day) => day.coverage)))} %`,
    42,
    606,
  )
  rule(587)
  text('Énergie réalisée : deux moitiés de période', 42, 559, 15, true)
  text(
    `Début : ${number(avg(early))} kcal (${early.length} j)   |   Fin : ${number(avg(late))} kcal (${late.length} j)`,
    42,
    535,
  )
  text(
    typical
      ? `Journée médiane en énergie : ${typical.day.date}, ${number(typical.energy)} kcal.`
      : 'Aucune journée clôturée avec énergie complète.',
    42,
    512,
  )
  rule(490)
  const latest = summaries.at(-1)
  text(
    latest ? `Objectifs au dernier bilan (${latest.date})` : 'Objectifs au dernier bilan',
    42,
    461,
    15,
    true,
  )
  text('Min.', 267, 436, 10, true)
  text('Max.', 410, 436, 10, true)
  nutrients.forEach((key, index) => {
    const bounds = latest?.targets[key]
    const y = 414 - index * 21
    text(labels[index]!, 42, y)
    text(number(bounds?.low), 267, y)
    text(number(bounds?.high), 410, y)
  })
  rule(288)
  text('Méthode et limites', 42, 258, 15, true)
  const method = [
    'Énergie moyenne : jours clôturés avec apport complet uniquement ; pas de valeur imputée.',
    'Couverture : part pondérée des cibles actives dont l’apport est connu (0 % sans cible).',
    'Note : jour clôturé, au moins 3 cibles renseignées et 80 % de couverture minimum.',
    'La journée médiane décrit un exemple observé, pas une recommandation.',
    'Les dates et habitudes restent susceptibles de permettre une réidentification.',
    'Le CSV et le JSON contiennent les valeurs et cibles journalières détaillées.',
  ]
  method.forEach((line, index) => text(line, 42, 232 - index * 19, 10))

  for (let firstRow = 0; firstRow < summaries.length; firstRow += 30) {
    const table = setup('Bilans journaliers', 2 + firstRow / 30)
    const columns = [42, 147, 259, 351, 430]
    ;['Date locale', 'Jour clôturé', 'kcal réalisées', 'Note / 100', 'Couverture (%)'].forEach(
      (value, index) => table.text(value, columns[index]!, 680, 10, true),
    )
    summaries.slice(firstRow, firstRow + 30).forEach((day, row) => {
      const y = 658 - row * 19
      ;[
        day.date,
        day.closed ? 'Oui' : 'Non',
        number(kcal(day)),
        number(day.score),
        number(day.coverage),
      ].forEach((value, index) => table.text(value, columns[index]!, y, 10))
      if (row % 5 === 4) table.rule(y - 7)
    })
  }
  return pdf.save()
}
