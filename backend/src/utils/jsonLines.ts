import fs from 'fs/promises'

/**
 * The values of a file with one JSON value per line, read as they are asked for: a big list (the TV catalogue, a guide)
 * goes through the server without ever being in memory whole.
 */
export async function* jsonLines<T>(file: string): AsyncGenerator<T, void, undefined> {
  const handle = await fs.open(file)
  try {
    for await (const line of handle.readLines()) if (line) yield JSON.parse(line) as T
  } finally { await handle.close() }
}
