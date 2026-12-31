import postcss from 'postcss'
import { expect, it } from 'vitest'
import { ink, rem } from '../../tools/css'

const made = async (css: string) => (await postcss([ink(), rem()]).process(css, { from: undefined })).css.replace(/\s+/g, ' ')

it('writes a colour twice: Sombre, then Clair', async () => {
  expect(await made('.a, .b { left: 184px; color: ink(label); }')).toBe('.a, .b { left: 1.84rem; color: #f5f5f7; }.clair .a, .clair .b { color: #1d1d1f; }')
  expect(await made('.a { background: linear-gradient(ink(bg, 0), ink(bg)); }')).toContain('linear-gradient(rgba(28, 28, 30, 0), #1c1c1e)')
})

it('writes once what is the same in both', async () => {
  expect(await made('.a { width: 5px; margin: -540px 0 0 .5px; }')).toBe('.a { width: 0.05rem; margin: -5.4rem 0 0 0.005rem; }')
})

it('leaves a line of one pixel to the television', async () => {
  expect(await made('.a { height: 1px; border-top: 1px solid ink(sep); }')).toBe('.a { height: 1px; border-top: 1px solid rgba(255, 255, 255, .1); }.clair .a { border-top: 1px solid rgba(60, 60, 67, .16); }')
})

it('knows its colours', async () => {
  await expect(made('.a { color: ink(nothing); }')).rejects.toThrow('no such colour')
  await expect(made('.a { color: ink(fill, .5); }')).rejects.toThrow('only a plain colour')
})
