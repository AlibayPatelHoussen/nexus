/** Writes src/ui/lucide.ts from the icons of the Android app (Lucide, ISC; made by its own dev/icons.mjs): `node icons.mjs`. */
import fs from 'node:fs'
import path from 'node:path'

const { dirname } = import.meta
const android = fs.readFileSync(path.join(dirname, '../../android/app/src/main/kotlin/app/nexus/tv/ui/Lucide.kt'), 'utf8')
const icons = [...android.matchAll(/^ {4}(\w+)\((".+")\)[,;]$/gm)].map(([, name, shapes]) => `  ${name}: [${shapes.replaceAll('"', "'")}],`)

fs.writeFileSync(path.join(dirname, '../src/ui/lucide.ts'), `/** The icons of the web app (Lucide, ISC licence), 24 × 24. Written by dev/icons.mjs. */
export const LUCIDE = {
${icons.join('\n')}
}
export type Lucide = keyof typeof LUCIDE
`)
console.log(`${icons.length} icons`)
