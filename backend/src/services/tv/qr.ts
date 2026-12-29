import sharp from 'sharp'
import { encode } from 'uqr'

/** One square of the code, in pixels: sharp on a 4K television too */
const SQUARE = 12

/** An address as a QR code on its white plate with round corners, ready for a television's screen (PNG, base64: no app draws it). */
export async function qrPicture(address: string): Promise<string> {
  // (black on white, with a margin: phones read nothing else reliably)
  const { data, size } = encode(address, { ecc: 'M', border: 3 })
  const squares = data.map((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : '')).join('')).join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size * SQUARE}" height="${size * SQUARE}" viewBox="0 0 ${size} ${size}">`
    + `<rect width="${size}" height="${size}" rx="${(size * 36) / 420}" fill="#fff"/><path d="${squares}" shape-rendering="crispEdges"/></svg>`
  return (await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer()).toString('base64')
}
