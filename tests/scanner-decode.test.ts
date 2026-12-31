import { describe, expect, it } from 'vitest'
import { barcodeKeys, decodeRow } from '../src/ui/scanner-decode'
import { badChecksum, knownEan, unknownEan } from './fixtures/ean'

const grayscale = (modules: string, width: number) =>
  Uint8Array.from([...modules].flatMap((bit) => Array<number>(width).fill(bit === '1' ? 18 : 232)))

it('distingue un EAN-8 et un UPC-E de mêmes chiffres, sans déduire le format en saisie manuelle', () => {
  const symbol = (bits: string) => grayscale('0000000000' + bits.replaceAll(' ', '') + '0000000000', 3)
  const ean = symbol('101 0011001 0010011 0111101 0100011 01010 1001110 1010000 1000100 1110010 101')
  const upc = symbol('101 0010011 0111101 0100011 0111001 0000101 0010001 010101')
  expect(decodeRow(ean)).toBe('12345670')
  expect(decodeRow(upc)).toBe('123456000070')
  expect(barcodeKeys('12345670').has('123456000070')).toBe(false)
  expect(barcodeKeys('123456000070').has('12345670')).toBe(false)
  expect(barcodeKeys('123456000070').has('0123456000070')).toBe(true)
})

describe('Décodage EAN-13 local', () => {
  it.each([2, 5])('lit un symbole à %i pixels par module, dans les deux sens', (width) => {
    for (const { code, modules } of [knownEan, unknownEan]) {
      const row = grayscale(modules, width)
      expect(decodeRow(row)).toBe(code)
      expect(decodeRow(row.reverse())).toBe(code)
    }
  })

  it('refuse un symbole dont seul le chiffre de contrôle est erroné', () => {
    expect(badChecksum).not.toBe(knownEan.modules)
    expect(badChecksum).toHaveLength(knownEan.modules.length)
    expect(decodeRow(grayscale(badChecksum, 4))).toBeUndefined()
  })
})
