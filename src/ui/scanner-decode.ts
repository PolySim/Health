// EAN/UPC: each digit spans four alternating runs totalling seven modules.
const odd = ['3211', '2221', '2122', '1411', '1132', '1231', '1114', '1312', '1213', '3112']
const patterns = [...odd, ...odd.map((s) => [...s].reverse().join(''))].map((s) => [...s].map(Number))
const eanParity = [
  '000000',
  '001011',
  '001101',
  '001110',
  '010011',
  '011001',
  '011100',
  '010101',
  '010110',
  '011010',
]
const upcParity = [
  '111000',
  '110100',
  '110010',
  '110001',
  '101100',
  '100110',
  '100011',
  '101010',
  '101001',
  '100101',
]

function valid(code: string) {
  return [...code].reverse().reduce((sum, digit, i) => sum + Number(digit) * (i % 2 ? 3 : 1), 0) % 10 === 0
}

function expandUpc(code: string) {
  const [n, a, b, c, d, e, f, check] = code
  if (Number(f) <= 2) return `${n}${a}${b}${f}0000${c}${d}${e}${check}`
  if (f === '3') return `${n}${a}${b}${c}00000${d}${e}${check}`
  if (f === '4') return `${n}${a}${b}${c}${d}00000${e}${check}`
  return `${n}${a}${b}${c}${d}${e}0000${f}${check}`
}

export function barcodeKeys(code: string) {
  const keys = new Set([code])
  if (code.length === 12 && valid(code)) keys.add('0' + code)
  if (code.length === 13 && code.startsWith('0') && valid(code)) keys.add(code.slice(1))
  return keys
}

function readSymbol(runs: number[], start: number, format: 'ean13' | 'ean8' | 'upce') {
  const compact = format === 'upce'
  const half = format === 'ean8' ? 4 : 6
  const end = start + (compact ? 33 : 11 + 8 * half)
  if (end >= runs.length) return
  const moduleWidth = (runs[start]! + runs[start + 1]! + runs[start + 2]!) / 3
  if (moduleWidth < 1.25 || Math.min(runs[start - 1]!, runs[end]!) < moduleWidth * 3) return
  let pos = start
  function guard(count: number) {
    for (let i = 0; i < count; i++)
      if (Math.abs(runs[pos++]! - moduleWidth) > moduleWidth * 0.75) return false
    return true
  }
  if (!guard(3)) return
  let digits = ''
  let parity = ''
  for (let i = 0; i < (compact ? half : half * 2); i++) {
    if (i === half && !guard(5)) return
    const widths = runs.slice(pos, pos + 4)
    pos += 4
    const scale = widths.reduce((a, b) => a + b) / 7
    if (Math.abs(scale - moduleWidth) > moduleWidth * 0.55) return
    let best = 1.7
    let digit = -1
    const count = i < half && half === 6 ? 20 : 10
    for (let j = 0; j < count; j++) {
      let error = 0
      for (let k = 0; k < 4; k++) error += Math.abs(widths[k]! / scale - patterns[j]![k]!)
      if (error < best) {
        digit = j
        best = error
      }
    }
    if (digit < 0) return
    digits += digit % 10
    if (i < half) parity += digit < 10 ? '0' : '1'
  }
  if (!guard(compact ? 6 : 3)) return
  if (compact) {
    const check = upcParity.indexOf(parity)
    const inverse = upcParity.indexOf([...parity].map((bit) => (bit === '1' ? '0' : '1')).join(''))
    if (check < 0 && inverse < 0) return
    const code = check >= 0 ? `0${digits}${check}` : `1${digits}${inverse}`
    // Seules les barres UPC-E identifient le format : huit chiffres seuls peuvent être un EAN-8.
    const expanded = expandUpc(code)
    return valid(expanded) ? expanded : undefined
  }
  if (half === 6) {
    const first = eanParity.indexOf(parity)
    if (first < 0) return
    digits = first + digits
  }
  if (valid(digits)) return digits.length === 13 && digits.startsWith('0') ? digits.slice(1) : digits
}

export function decodeRow(row: Uint8Array) {
  let low = 255,
    high = 0
  for (const value of row) {
    low = Math.min(low, value)
    high = Math.max(high, value)
  }
  if (high - low < 35) return
  const runs = [0]
  for (const value of row) {
    const dark = value < (low + high) / 2
    if (dark !== (runs.length % 2 === 0)) runs.push(0)
    runs[runs.length - 1]!++
  }
  if (runs.length % 2 === 0) runs.push(0)
  for (let direction = 0; direction < 2; direction++) {
    for (let start = 1; start + 33 < runs.length; start += 2) {
      if (runs[start - 1]! < 4) continue
      const result =
        readSymbol(runs, start, 'ean13') ?? readSymbol(runs, start, 'ean8') ?? readSymbol(runs, start, 'upce')
      if (result) return result
    }
    runs.reverse()
  }
}

// Sample a narrow band rather than copying the whole camera frame to JS.
export function readFrame(video: HTMLVideoElement, ctx: CanvasRenderingContext2D) {
  const { videoWidth: w, videoHeight: h } = video
  if (!w || !h || video.readyState < 2) return
  const width = Math.min(w, 1600)
  if (ctx.canvas.width !== width) ctx.canvas.width = width
  for (let y = 0; y < 9; y++) {
    ctx.drawImage(video, 0, Math.round(h * (0.5 + (y - 4) * 0.016)), w, 1, 0, y, width, 1)
  }
  const { data } = ctx.getImageData(0, 0, width, 9)
  const row = new Uint8Array(width)
  const seen = new Set<string>()
  for (let y = 0; y < 9; y++) {
    for (let x = 0; x < width; x++) {
      const p = 4 * (y * width + x)
      row[x] = (data[p]! + 2 * data[p + 1]! + data[p + 2]!) / 4
    }
    const code = decodeRow(row)
    if (!code) continue
    if (seen.has(code)) return code
    seen.add(code)
  }
}
