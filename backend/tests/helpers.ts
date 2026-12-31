import jwt from 'jsonwebtoken'
import type { TokenType } from '../src/middleware/auth'

/**
 * Accounts the tests' tokens belong to: every request checks its session against the
 * database (account exists, not expired, current session version), so they really exist
 * (made by tests/setupDb.ts before each integration file).
 */
export const FIXTURES = {
  admin: { id: '00000000-0000-4000-8000-00000000ad01', username: 'test-admin' },
  user: { id: '00000000-0000-4000-8000-000000000001', username: 'test-user' },
  other: { id: '00000000-0000-4000-8000-000000000002', username: 'test-other' },
} as const

export function makeToken(role: 'admin' | 'user' = 'admin', typ: TokenType = 'access', userId: string = FIXTURES[role].id): string {
  const secret = typ === 'refresh'
    ? process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET!
    : process.env.JWT_SECRET!
  return jwt.sign({ userId, username: `test${role}`, role, typ }, secret, { expiresIn: '1h' })
}

/** An account of its own for a test file: the files run side by side on one database. */
export async function testAccount(username: string): Promise<string> {
  const { query } = await import('../src/config/database')
  const { rows } = await query<{ id: string }>(
    `INSERT INTO users (username, email, password, role) VALUES ($1, $2, 'x', 'user')
     ON CONFLICT (username) DO UPDATE SET role = 'user', session_version = 1, can_media = TRUE, can_iptv = TRUE RETURNING id`, [username, `${username}@test.io`])
  return rows[0].id
}

/** The channels' catalogue is one for every test (an import replaces it): a file that imports one waits for its turn. */
export async function holdCatalogue(): Promise<() => Promise<void>> {
  const { db } = await import('../src/config/database')
  const client = await db.connect()
  await client.query('SELECT pg_advisory_lock(7420)')
  return async () => { await client.query('SELECT pg_advisory_unlock(7420)'); client.release() }
}

/**
 * « Is its file still there? » (each scan, « Nettoyer ») looks at the whole library: here, at the titles of `dir` only.
 * The files of tests run side by side on one database, and one that scans would forget the titles that the others made up
 * without a file. Undone by jest.restoreAllMocks().
 */
export async function onlyTitlesIn(dir: string): Promise<void> {
  const db = await import('../src/config/database')
  const { query } = db
  jest.spyOn(db, 'query').mockImplementation(((sql: string, params?: unknown[]) =>
    query(sql.startsWith('SELECT id, file_path FROM media_items WHERE type') ? `${sql} AND starts_with(file_path, '${dir}')` : sql, params)) as never)
}
