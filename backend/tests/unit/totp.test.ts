import { seal, unseal } from '../../src/utils/seal'
import { matchTotp, newTotpKey, toBase32, totpCode, totpStep, totpUri } from '../../src/utils/totp'

describe('One-time codes (RFC 6238)', () => {
  // The RFC's own key and moments (its codes have 8 digits: the apps show the last 6)
  const KEY = toBase32(Buffer.from('12345678901234567890'))
  it.each([
    [59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130'],
  ])('at %i s: %s', (seconds, code) => {
    expect(totpCode(KEY, totpStep(seconds * 1000))).toBe(code)
    expect(matchTotp(KEY, code, seconds * 1000)).toBe(totpStep(seconds * 1000))
  })

  it('writes keys the way the apps read them (RFC 4648)', () => {
    expect(KEY).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')
    for (const [text, coded] of [['f', 'MY'], ['fo', 'MZXQ'], ['foo', 'MZXW6'], ['foob', 'MZXW6YQ'], ['fooba', 'MZXW6YTB'], ['foobar', 'MZXW6YTBOI']]) {
      expect(toBase32(Buffer.from(text))).toBe(coded)
    }
    expect(newTotpKey()).toMatch(/^[A-Z2-7]{32}$/)
    expect(newTotpKey()).not.toBe(newTotpKey())
  })

  it('takes a clock 30 seconds off, no more; nothing but six digits', () => {
    const at = 1_800_000_000_000, step = totpStep(at)
    expect([-2, -1, 0, 1, 2].map((d) => matchTotp(KEY, totpCode(KEY, step + d), at))).toEqual([null, step - 1, step, step + 1, null])
    for (const code of ['', '12345', '1234567', 'abcdef', `${totpCode(KEY, step)} `]) expect(matchTotp(KEY, code, at)).toBeNull()
  })

  it('gives the app the key, the account and the site', () => {
    const uri = new URL(totpUri(KEY, 'alice@home.fr'))
    expect(uri.href).toMatch(/^otpauth:\/\/totp\/Nexus:alice%40home\.fr\?/)
    expect(Object.fromEntries(uri.searchParams)).toEqual({ secret: KEY, issuer: 'Nexus', algorithm: 'SHA1', digits: '6', period: '30' })
  })
})

describe('Sealed texts', () => {
  const secret = process.env.JWT_SECRET
  beforeEach(() => { process.env.JWT_SECRET = 'a_secret_for_the_unit_tests_long_enough' })
  afterAll(() => { process.env.JWT_SECRET = secret })

  it('open for the same use and the same owner only, and show nothing', () => {
    const sealed = seal('a use', 'MOTDEPASSE', { bound: 'chaîne 1' })
    expect(sealed).toMatch(/^[\w-]+$/)
    expect(Buffer.from(sealed, 'base64url').toString('latin1')).not.toContain('MOTDEPASSE')
    expect(seal('a use', 'MOTDEPASSE', { bound: 'chaîne 1' })).not.toBe(sealed)
    expect(unseal('a use', sealed, 'chaîne 1')).toBe('MOTDEPASSE')
    expect(unseal('a use', sealed, 'chaîne 2')).toBeNull()
    expect(unseal('another use', sealed, 'chaîne 1')).toBeNull()
    // One byte of the tag changed (replacing the last characters by « AA » left it as it was ~1 time in 256)
    const bytes = Buffer.from(sealed, 'base64url'); bytes[bytes.length - 1] ^= 1
    expect(unseal('a use', bytes.toString('base64url'), 'chaîne 1')).toBeNull()
    expect(unseal('a use', '')).toBeNull()
    process.env.JWT_SECRET = 'another_secret_for_the_unit_tests_long_enough'
    expect(unseal('a use', sealed, 'chaîne 1')).toBeNull()
  })
})
