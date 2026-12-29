import crypto from 'crypto'
import AdmZip from 'adm-zip'
import { newKey, signed, withFile } from '../../src/services/tv/apk'

/** An app: a small file, then one of more than two « chunks » (its digest is made of pieces of 1 MB) */
const zip = () => {
  const z = new AdmZip()
  z.addFile('AndroidManifest.xml', Buffer.from('<manifest/>'))
  z.addFile('classes.dex', crypto.randomBytes(2_500_000))
  return z.toBuffer()
}
const u32 = (b: Buffer, at: number) => b.readUInt32LE(at)
/** What has its length written before it, one after the other */
const slices = (b: Buffer): Buffer[] => {
  const all: Buffer[] = []
  for (let at = 0; at < b.length; at += 4 + u32(b, at)) all.push(b.subarray(at + 4, at + 4 + u32(b, at)))
  return all
}

/** The signature read again as Android does it (source.android.com, « APK Signature Scheme v2 ») */
function verify(apk: Buffer): crypto.X509Certificate {
  const end = apk.length - 22
  expect(u32(apk, end)).toBe(0x06054b50)
  const table = u32(apk, end + 16)
  expect(table + u32(apk, end + 12)).toBe(end)
  expect(apk.toString('latin1', table - 16, table)).toBe('APK Sig Block 42')
  const size = Number(apk.readBigUInt64LE(table - 24))
  const start = table - size - 8
  expect(Number(apk.readBigUInt64LE(start))).toBe(size)
  const pair = apk.subarray(start + 8, table - 24)
  expect(Number(pair.readBigUInt64LE(0))).toBe(pair.length - 8)
  expect(u32(pair, 8)).toBe(0x7109871a)

  const [signers] = slices(pair.subarray(12))
  const [signer] = slices(signers)
  const [what, signatures, publicKey] = slices(signer)
  const [signature] = slices(signatures)
  expect(u32(signature, 0)).toBe(0x0103)
  const key = crypto.createPublicKey({ key: publicKey, format: 'der', type: 'spki' })
  expect(crypto.verify('sha256', what, key, slices(signature.subarray(4))[0])).toBe(true)

  const [digests, certificates, more] = slices(what)
  expect(more.length).toBe(0)
  const cert = new crypto.X509Certificate(slices(certificates)[0])
  expect(cert.publicKey.export({ type: 'spki', format: 'der' })).toEqual(publicKey)

  // The digest covers all but the signature itself: the last record as if the signature was not there
  const last = Buffer.from(apk.subarray(end))
  last.writeUInt32LE(start, 16)
  const pieces: Buffer[] = []
  for (const part of [apk.subarray(0, start), apk.subarray(table, end), last]) {
    for (let at = 0; at < part.length; at += 1 << 20) {
      const chunk = part.subarray(at, at + (1 << 20)), n = Buffer.alloc(4)
      n.writeUInt32LE(chunk.length)
      pieces.push(crypto.createHash('sha256').update(Buffer.from([0xa5])).update(n).update(chunk).digest())
    }
  }
  const n = Buffer.alloc(4)
  n.writeUInt32LE(pieces.length)
  const digest = slices(digests)[0]
  expect(u32(digest, 0)).toBe(0x0103)
  expect(slices(digest.subarray(4))[0]).toEqual(crypto.createHash('sha256').update(Buffer.from([0x5a])).update(n).update(Buffer.concat(pieces)).digest())
  return cert
}

describe('The Android app, signed by this Nexus', () => {
  it('holds one more file, the others where they were', () => {
    const app = zip()
    const mine = withFile(app, 'assets/nexus.json', Buffer.from('{"build":"abc"}'))
    const read = new AdmZip(mine)
    expect(read.getEntries().map((e) => e.entryName)).toEqual(['AndroidManifest.xml', 'classes.dex', 'assets/nexus.json'])
    expect(read.readAsText('assets/nexus.json')).toBe('{"build":"abc"}')
    expect(read.readFile('classes.dex')).toEqual(new AdmZip(app).readFile('classes.dex'))
    expect(mine.subarray(0, 1000)).toEqual(app.subarray(0, 1000))
    // (at a multiple of 4, whatever stands before it: what Android's own tool checks)
    for (const name of ['a', 'ab', 'abc', 'abcd']) expect(withFile(app, name, Buffer.from('{"here":1}')).indexOf('{"here":1}') % 4).toBe(0)
    expect(() => withFile(Buffer.from('a page of GitHub, not an app'), 'a', Buffer.from('b'))).toThrow('not an APK')
  })

  it('is signed as Android reads it, by a certificate that stays the same', async () => {
    const by = await newKey()
    const app = withFile(zip(), 'assets/nexus.json', Buffer.from('{}'))
    const cert = verify(signed(app, by))
    expect(cert.subject).toBe('CN=Nexus')
    expect(cert.verify(cert.publicKey)).toBe(true)
    expect(new Date(cert.validFrom) < new Date() && new Date(cert.validTo) > new Date('2100-01-01')).toBe(true)
    // Signed again (another version, or one already signed): the same maker, a single signature
    const again = signed(signed(app, by), by)
    expect(verify(again).fingerprint256).toBe(cert.fingerprint256)
    expect(again.length).toBe(signed(app, by).length)
    expect(new AdmZip(again).readAsText('assets/nexus.json')).toBe('{}')
    expect(new crypto.X509Certificate(Buffer.from((await newKey()).cert, 'base64')).fingerprint256).not.toBe(cert.fingerprint256)
  })
})
