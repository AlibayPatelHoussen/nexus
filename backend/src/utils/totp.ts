import crypto from 'crypto'

/*
 * The six-digit codes of the authenticator apps (RFC 6238): HMAC-SHA-1 of the current half-minute,
 * the settings every app understands. Nothing here reads or keeps anything: services/twoFactor.ts does.
 */

const STEP_S = 30
const DIGITS = 6
/** A clock a little off: the code just before and the one just after are taken too */
const DRIFT = 1

/** Base32 (RFC 4648), the way the apps write a key */
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function toBase32(data: Buffer): string {
  let bits = 0, value = 0, out = ''
  for (const byte of data) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) { bits -= 5; out += LETTERS[(value >>> bits) & 31] }
    value &= (1 << bits) - 1
  }
  return bits ? out + LETTERS[(value << (5 - bits)) & 31] : out
}

function fromBase32(text: string): Buffer {
  const out: number[] = []
  let bits = 0, value = 0
  for (const letter of text) {
    value = (value << 5) | LETTERS.indexOf(letter)
    bits += 5
    if (bits >= 8) { bits -= 8; out.push((value >>> bits) & 255) }
    value &= (1 << bits) - 1
  }
  return Buffer.from(out)
}

/** A new key: 160 random bits, as long as the SHA-1 it goes in (32 letters) */
export const newTotpKey = () => toBase32(crypto.randomBytes(20))

export const totpStep = (at = Date.now()) => Math.floor(at / 1000 / STEP_S)

export function totpCode(key: string, step = totpStep()): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const mac = crypto.createHmac('sha1', fromBase32(key)).update(counter).digest()
  const from = mac[mac.length - 1] & 15
  return String((mac.readUInt32BE(from) & 0x7fffffff) % 10 ** DIGITS).padStart(DIGITS, '0')
}

/** The half-minute this code belongs to; null when it is none of the key's codes at that time. */
export function matchTotp(key: string, code: string, at = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null
  const now = totpStep(at)
  for (let step = now - DRIFT; step <= now + DRIFT; step++) {
    if (crypto.timingSafeEqual(Buffer.from(totpCode(key, step)), Buffer.from(code))) return step
  }
  return null
}

/** What the QR code says: the apps read the key, the account and the site in it. */
export function totpUri(key: string, account: string, issuer = 'Nexus'): string {
  const params = new URLSearchParams({ secret: key, issuer, algorithm: 'SHA1', digits: String(DIGITS), period: String(STEP_S) })
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?${params}`
}
