import path from 'path'
import { FIXTURES } from './helpers'

// Integration tests: the accounts behind makeToken() exist (role, session version 1, no expiry)
beforeAll(async () => {
  if (!expect.getState().testPath?.includes(`${path.sep}integration${path.sep}`)) return
  const { query } = await import('../src/config/database')
  for (const [role, f] of [['admin', FIXTURES.admin], ['user', FIXTURES.user], ['user', FIXTURES.other]] as const) {
    // The files run side by side: on a new database, several make these accounts at the same moment.
    // No target: « ON CONFLICT (id) » let the name be refused to the one that came second
    await query(
      `INSERT INTO users (id, username, email, password, role) VALUES ($1, $2, $3, 'x', $4) ON CONFLICT DO NOTHING`,
      [f.id, f.username, `${f.username}@fixtures.test`, role],
    )
    await query('UPDATE users SET role = $2, session_version = 1, expires_at = NULL WHERE id = $1', [f.id, role])
  }
})
