import crypto from 'crypto'

/*
 * Small texts Nexus gives out or keeps encrypted (AES-256-GCM: unreadable and unforgeable), with a key
 * of its own for each use, all drawn from JWT_SECRET.
 */

const IV = 12
const TAG = 16

const keys = new Map<string, { secret: string; key: Buffer }>()
export function keyFor(use: string): Buffer {
  const secret = process.env.JWT_SECRET ?? ''
  const known = keys.get(use)
  if (known?.secret === secret) return known.key
  const key = Buffer.from(crypto.hkdfSync('sha256', secret, '', `nexus ${use}`, 32))
  keys.set(use, { secret, key })
  return key
}

/**
 * `bound`: what the text belongs to; it only opens with the same one.
 * `nonce`: drawn from the text by the caller when the same text must always give the same seal (else random).
 */
export function seal(use: string, text: string, { bound = '', nonce = crypto.randomBytes(IV) }: { bound?: string; nonce?: Buffer } = {}): string {
  const iv = nonce.subarray(0, IV)
  const c = crypto.createCipheriv('aes-256-gcm', keyFor(use), iv, { authTagLength: TAG }).setAAD(Buffer.from(bound))
  return Buffer.concat([iv, c.update(text, 'utf8'), c.final(), c.getAuthTag()]).toString('base64url')
}

/** The text back; null when it was not sealed here for this use (or JWT_SECRET changed since). */
export function unseal(use: string, sealed: string, bound = ''): string | null {
  const data = Buffer.from(sealed, 'base64url')
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', keyFor(use), data.subarray(0, IV), { authTagLength: TAG })
      .setAAD(Buffer.from(bound)).setAuthTag(data.subarray(-TAG))
    return Buffer.concat([d.update(data.subarray(IV, -TAG)), d.final()]).toString('utf8')
  } catch { return null }
}
