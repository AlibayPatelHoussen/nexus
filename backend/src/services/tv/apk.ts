import crypto from 'crypto'
import { promisify } from 'util'
import zlib from 'zlib'

/*
 * The Android app made this Nexus' own: a file added to the one GitHub builds, then the whole signed with a key only this
 * server has. An Android television takes an update when the same key signed it, and every one since Android 7 reads this
 * signature (APK Signature Scheme v2: https://source.android.com/docs/security/features/apksigning/v2).
 */

// ─── The .zip an app is ──────────────────────────────────────────────────────
const END = 0x06054b50
const BLOCK_MAGIC = 'APK Sig Block 42'

const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b }
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b }

/** Its files, its table of contents, its last record (an earlier signature is left out) */
function sections(apk: Buffer): { files: Buffer; table: Buffer; end: Buffer } {
  let at = apk.length - 22
  while (at >= 0 && at > apk.length - 22 - 65536 && (apk.readUInt32LE(at) !== END || at + 22 + apk.readUInt16LE(at + 20) !== apk.length)) at--
  if (at < 0 || apk.readUInt32LE(at) !== END) throw new Error('not an APK')
  const size = apk.readUInt32LE(at + 12), start = apk.readUInt32LE(at + 16)
  if (start + size !== at) throw new Error('not an APK')
  let files = start
  if (start > 32 && apk.toString('latin1', start - 16, start) === BLOCK_MAGIC) files = start - Number(apk.readBigUInt64LE(start - 24)) - 8
  if (files < 0) throw new Error('not an APK')
  return { files: apk.subarray(0, files), table: apk.subarray(start, at), end: Buffer.from(apk.subarray(at, at + 20)) }
}

function whole(files: Buffer[], table: Buffer[], end: Buffer, added = 0): Buffer {
  const [before, contents] = [Buffer.concat(files), Buffer.concat(table)]
  const last = Buffer.concat([end.subarray(0, 20), u16(0)])
  for (const field of [8, 10]) last.writeUInt16LE(end.readUInt16LE(field) + added, field)
  last.writeUInt32LE(contents.length, 12)
  last.writeUInt32LE(before.length, 16)
  return Buffer.concat([before, contents, last])
}

/** The app with one more file; the others stay where they are (Android wants what is not compressed at multiples of 4). */
export function withFile(apk: Buffer, name: string, data: Buffer): Buffer {
  const { files, table, end } = sections(apk)
  const called = Buffer.from(name)
  // Version 1.0, no option, not compressed, 1 January 1980
  const about = Buffer.concat([u16(10), u16(0), u16(0), u16(0), u16(0x21), u32(zlib.crc32(data)), u32(data.length), u32(data.length), u16(called.length)])
  const filling = Buffer.alloc((4 - (files.length + 30 + called.length) % 4) % 4)
  return whole(
    [files, Buffer.from('PK\x03\x04', 'latin1'), about, u16(filling.length), called, filling, data],
    [table, Buffer.from('PK\x01\x02', 'latin1'), u16(10), about, u16(0), u16(0), u16(0), u16(0), u32(0), u32(files.length), called], end, 1)
}

// ─── Signature ───────────────────────────────────────────────────────────────
const V2 = 0x7109871a
/** RSA (PKCS #1 v1.5) with SHA-256 */
const RSA_SHA256 = 0x0103
const CHUNK = 1024 * 1024

const sha256 = (...parts: Buffer[]) => { const h = crypto.createHash('sha256'); for (const p of parts) h.update(p); return h.digest() }
/** Its length, then itself: how everything is written in there */
const sized = (...parts: Buffer[]) => { const b = Buffer.concat(parts); return Buffer.concat([u32(b.length), b]) }

function digestOf(parts: Buffer[]): Buffer {
  const all: Buffer[] = []
  for (const part of parts) {
    for (let at = 0; at < part.length; at += CHUNK) {
      const chunk = part.subarray(at, at + CHUNK)
      all.push(sha256(Buffer.from([0xa5]), u32(chunk.length), chunk))
    }
  }
  return sha256(Buffer.from([0x5a]), u32(all.length), ...all)
}

export interface AppKey {
  /** PKCS #8, PEM */
  key: string
  /** X.509, DER in base64: what Android recognises the app's maker by */
  cert: string
}

export function signed(apk: Buffer, by: AppKey): Buffer {
  const { files, table, end } = sections(apk)
  const key = crypto.createPrivateKey(by.key)
  const last = whole([files], [table], end).subarray(-22)
  const digest = digestOf([files, table, last])
  const what = Buffer.concat([sized(sized(u32(RSA_SHA256), sized(digest))), sized(sized(Buffer.from(by.cert, 'base64'))), sized()])
  const signer = sized(
    sized(what),
    sized(sized(u32(RSA_SHA256), sized(crypto.sign('sha256', what, key)))),
    sized(crypto.createPublicKey(key).export({ type: 'spki', format: 'der' })))
  const value = sized(signer)
  const pair = Buffer.concat([u64(4 + value.length), u32(V2), value])
  const size = u64(pair.length + 8 + BLOCK_MAGIC.length)
  return whole([files, size, pair, size, Buffer.from(BLOCK_MAGIC, 'latin1')], [table], end)
}

// ─── The key ─────────────────────────────────────────────────────────────────
/** ASN.1, as certificates are written: a kind, a length, a content */
function der(kind: number, ...content: Buffer[]): Buffer {
  const body = Buffer.concat(content)
  const n = body.length
  const length = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]
  return Buffer.concat([Buffer.from([kind, ...length]), body])
}
const sequence = (...content: Buffer[]) => der(0x30, ...content)
const oid = (...bytes: number[]) => der(0x06, Buffer.from(bytes))
const SHA256_WITH_RSA = sequence(oid(0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b), der(0x05))
const COMMON_NAME = oid(0x55, 0x04, 0x03)

/** A key and its certificate, signed by itself as those of every Android app are; made once per Nexus. */
export async function newKey(name = 'Nexus'): Promise<AppKey> {
  const { privateKey, publicKey } = await promisify(crypto.generateKeyPair)('rsa', { modulusLength: 2048 })
  const who = sequence(der(0x31, sequence(COMMON_NAME, der(0x0c, Buffer.from(name)))))
  const serial = crypto.randomBytes(16)
  serial[0] = (serial[0] & 0x7f) | 0x40 // (a number above zero)
  // Android never minds the dates; long ones all the same
  const dates = sequence(der(0x17, Buffer.from('200101000000Z')), der(0x18, Buffer.from('21200101000000Z')))
  const about = sequence(der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), SHA256_WITH_RSA, who, dates, who, publicKey.export({ type: 'spki', format: 'der' }))
  const cert = sequence(about, SHA256_WITH_RSA, der(0x03, Buffer.from([0]), crypto.sign('sha256', about, privateKey)))
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), cert: cert.toString('base64') }
}
