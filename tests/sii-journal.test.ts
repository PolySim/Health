import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { siiNoticeVersion } from '../src/contracts'
import { commandSchema } from '../src/server/workspace-schema'

const profileId = randomUUID()
const consentId = randomUUID()
const entry = { profileId, date: '2028-02-29', time: '23:59' }
const parse = (fields: object) =>
  commandSchema.safeParse({ type: 'recordSiiObservation', consentId, entry: { ...entry, ...fields } })

describe('validation du journal SII', () => {
  it('exige un consentement affirmatif pour la notice en cours et la révision affichée', () => {
    const request = {
      type: 'enableSiiJournal',
      profileId,
      noticeVersion: siiNoticeVersion,
      accepted: true,
      expectedConsentRevision: '0',
    }
    for (const fields of [
      { accepted: undefined },
      { accepted: false },
      { accepted: 'true' },
      { noticeVersion: 'v0' },
      ...[undefined, null, 0, '01', '-1', '1e3', '1'.repeat(20)].map((expectedConsentRevision) => ({
        expectedConsentRevision,
      })),
    ])
      expect(commandSchema.safeParse({ ...request, ...fields }).success).toBe(false)
    expect(commandSchema.safeParse(request).success).toBe(true)
  })

  it('exige un UUID de consentement pour la saisie et le retrait', () => {
    for (const command of [
      { type: 'recordSiiObservation', entry: { ...entry, pain: 0 } },
      { type: 'withdrawSiiJournal', profileId },
    ]) {
      expect(commandSchema.safeParse(command).success).toBe(false)
      expect(commandSchema.safeParse({ ...command, consentId: 'v1' }).success).toBe(false)
      expect(commandSchema.safeParse({ ...command, consentId }).success).toBe(true)
    }
  })

  it('préserve 0 et false sans inventer des valeurs pour les champs omis', () => {
    for (const symptoms of [
      { pain: 0 },
      { bloating: 0 },
      { urgency: false },
      { incomplete: false },
      { bristol: 1 },
      { bristol: 7 },
      { pain: 10, bloating: 10 },
    ]) {
      expect(parse(symptoms).data).toEqual({
        type: 'recordSiiObservation',
        consentId,
        entry: { ...entry, ...symptoms },
      })
    }
    expect(parse({ context: ' Contexte fictif ', note: ' Note fictive ' }).data).toMatchObject({
      entry: { context: 'Contexte fictif', note: 'Note fictive' },
    })
  })

  it('rejette les observations vides, hors plage ou étrangères au contrat', () => {
    for (const fields of [
      {},
      { pain: -1 },
      { pain: 11 },
      { pain: 2.5 },
      { bloating: -1 },
      { bloating: 11 },
      { bloating: '0' },
      { bristol: 0 },
      { bristol: 8 },
      { note: ' \n ' },
      { note: 'a\0' },
      { context: 'x'.repeat(4001) },
      { pain: null },
      { urgency: 'no' },
      { incomplete: 0 },
      { pain: 0, date: '2027-02-29' },
      { pain: 0, time: '24:00' },
      { pain: 0, time: '06:00Z' },
      { pain: 0, weight: '70' },
    ])
      expect(parse(fields).success, JSON.stringify(fields).slice(0, 100)).toBe(false)
  })
})
