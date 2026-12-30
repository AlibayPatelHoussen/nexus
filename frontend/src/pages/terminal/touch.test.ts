import { describe, expect, it } from 'vitest'
import type { IBuffer } from '@xterm/xterm'
import { give, landing, lineAt, rowAt, speedOf, textAround, wholeChars, wordAt } from './touch'

const COLS = 20
const SEPARATORS = ' ()[]{}\',"`'

/** A buffer of 20 columns: « + » first = the row goes on from the one above; Chinese and emoji take two cells */
function buffer(...rows: string[]): Pick<IBuffer, 'getLine'> {
  const lines = rows.map((row, y) => {
    const cells: { chars: string; width: number }[] = []
    for (const chars of row.replace(/^\+/, '')) {
      const wide = /[\u1100-\uffff]|\p{Extended_Pictographic}/u.test(chars)
      cells.push({ chars, width: wide ? 2 : 1 })
      if (wide) cells.push({ chars: '', width: 0 })
    }
    // A row that goes on is full, as in xterm
    const right = rows[y + 1]?.startsWith('+') ? cells.length === COLS : cells.length <= COLS
    if (!right) throw new Error(`${cells.length} colonnes : ${row}`)
    return { isWrapped: row.startsWith('+'), cells }
  })
  return {
    getLine: (y: number) => lines[y] && ({
      isWrapped: lines[y].isWrapped,
      getCell: (x: number) => { const c = lines[y].cells[x] ?? { chars: '', width: 1 }; return { getChars: () => c.chars, getWidth: () => c.width } },
    }),
  } as unknown as Pick<IBuffer, 'getLine'>
}
/** What a range holds, row after row */
function read(buf: Pick<IBuffer, 'getLine'>, r: [number, number] | null): string | null {
  if (!r) return null
  let out = ''
  for (let n = r[0]; n < r[1]; n++) out += buf.getLine(Math.floor(n / COLS))?.getCell(n % COLS)?.getChars() ?? ''
  return out
}
const at = (row: number, col: number) => row * COLS + col

describe('le mot sous le doigt', () => {
  const buf = buffer('ls -l "/srv/un film"', 'voir : (fichier.mkv)', '', '日本 x 😀 fin')
  const word = (row: number, col: number) => read(buf, wordAt(buf, COLS, at(row, col), SEPARATORS))

  it('va jusqu’aux séparateurs de xterm', () => {
    expect(word(0, 8)).toBe('/srv/un')
    expect(word(1, 12)).toBe('fichier.mkv')
  })
  it('ou le plus proche, à deux cellules', () => {
    expect(word(0, 2)).toBe('-l')           // l'espace : le mot qui suit
    expect(word(1, 19)).toBe('fichier.mkv') // la parenthèse
  })
  it('rien sur une place vide', () => {
    expect(word(2, 5)).toBeNull()
    expect(word(3, 17)).toBeNull()
  })
  it('jamais un mot de la ligne d’à côté', () => {
    expect(wordAt(buffer('abc', 'def'), COLS, at(0, 19), SEPARATORS)).toBeNull()
  })
  it('les caractères larges, touchés sur l’une ou l’autre moitié', () => {
    expect([word(3, 0), word(3, 1), word(3, 3)]).toEqual(['日本', '日本', '日本'])
    expect([word(3, 7), word(3, 8)]).toEqual(['😀', '😀'])
    expect(wordAt(buf, COLS, at(3, 8), SEPARATORS)).toEqual([at(3, 7), at(3, 9)])
  })
  it('suivi sur les lignes où il est coupé, pas sur les autres', () => {
    const long = buffer('voir https://exemple', '+.fr/un/chemin/assez/', '+long ok', 'suite')
    for (const n of [at(0, 10), at(1, 3), at(2, 1)]) {
      expect(read(long, wordAt(long, COLS, n, SEPARATORS))).toBe('https://exemple.fr/un/chemin/assez/long')
    }
    const full = buffer('12345678901234567890', 'suite')
    expect(read(full, wordAt(full, COLS, at(0, 19), SEPARATORS))).toBe('12345678901234567890')
  })
})

describe('la ligne', () => {
  it('entière, sans les blancs de la fin, sur toutes ses lignes d’écran', () => {
    const buf = buffer('root@nexus:~# ls    ', 'un très long texte q', '+ui continue ici   ', '')
    expect(lineAt(buf, COLS, at(0, 18))).toEqual([at(0, 0), at(0, 16)])
    expect(read(buf, lineAt(buf, COLS, at(2, 4)))).toBe('un très long texte qui continue ici')
    expect(lineAt(buf, COLS, at(1, 0))).toEqual(lineAt(buf, COLS, at(2, 0)))
    expect(lineAt(buf, COLS, at(3, 0))).toBeNull()
  })
})

describe('les bouts de la sélection', () => {
  it('jamais la moitié d’un caractère', () => {
    const buf = buffer('a日b')
    expect(wholeChars(buf, COLS, [2, 4])).toEqual([1, 4])
    expect(wholeChars(buf, COLS, [0, 2])).toEqual([0, 3])
    expect(wholeChars(buf, COLS, [0, 1])).toEqual([0, 1])
  })
  it('la loupe : six cellules de chaque côté, la partie choisie à part', () => {
    const buf = buffer('abcdefghijklmnopqrst', 'uvwxyz')
    expect(textAround(buf, COLS, [at(0, 3), at(0, 10)], 'end')).toEqual([{ text: 'efghij', on: true }, { text: 'klmnop', on: false }])
    expect(textAround(buf, COLS, [at(0, 3), at(0, 5)], 'start')).toEqual([{ text: '   abc', on: false }, { text: 'de', on: true }, { text: 'fghi', on: false }])
    // Une fin de ligne se montre au bout de cette ligne, pas au début de la suivante
    expect(textAround(buf, COLS, [at(0, 3), at(1, 0)], 'end')).toEqual([{ text: 'opqrst', on: true }, { text: '      ', on: false }])
  })
})

describe('le défilement', () => {
  const drag = (...moves: [number, number][]) => moves.map(([t, y]) => ({ t, y }))
  it('la vitesse du doigt sur son dernier dixième de seconde', () => {
    expect(speedOf(drag([0, 0], [20, 10], [40, 30], [60, 60]), 65)).toBe(1)
    expect(speedOf(drag([0, 500], [300, 100], [350, 50], [400, 0]), 405)).toBe(-1)
    expect(speedOf(drag([0, 0], [200, 80]), 205)).toBe(0.4)
  })
  it('nulle s’il s’était arrêté, ou n’a pas bougé', () => {
    expect(speedOf(drag([0, 0], [20, 10], [40, 30]), 200)).toBe(0)
    expect(speedOf(drag([0, 0]), 5)).toBe(0)
    expect(speedOf([], 5)).toBe(0)
  })
  it('l’élan finit sur une ligne entière', () => {
    expect(landing(1, -4, 16)).toBe(500)              // 499 px d'élan
    expect((landing(-2.3, -7, 16) - 7) % 16).toBeCloseTo(0)
  })
  it('sans élan : la ligne la plus proche', () => {
    expect(landing(0, -4, 16)).toBe(4)
    expect(landing(0.01, -12, 16)).toBe(-4)
  })
  it('la première ligne montrée : c’est la dernière qui est coupée, le long des touches', () => {
    expect(rowAt(160, 16)).toEqual({ top: 10, into: 0 })
    expect(rowAt(163, 16)).toEqual({ top: 11, into: -13 })
    expect(rowAt(0, 16).top + 0).toBe(0)
  })
  it('des centaines de petits pas finissent sur la ligne, pas une plus loin', () => {
    const row = 16.0000001
    let { top, into } = rowAt(200 * row, row)
    for (let left = 40 * row; left > 0;) {
      const d = Math.min(left, 0.3 + left * 0.033)
      left -= d
      ;({ top, into } = rowAt(top * row + into - d, row))
    }
    expect(top).toBe(160)
    expect(into).toBeCloseTo(0, 6)
  })
  it('tirer au-delà résiste de plus en plus', () => {
    expect(give(0, 600)).toBe(0)
    expect(give(100, 600)).toBeCloseTo(50.4, 1)
    expect(give(-100, 600)).toBeCloseTo(-50.4, 1)
    expect(give(200, 600) - give(100, 600)).toBeLessThan(give(100, 600))
    expect(give(1e6, 600)).toBeLessThan(600)
  })
})
