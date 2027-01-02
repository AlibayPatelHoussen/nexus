import './setupEnv'
import { db, query } from '../src/config/database'

/**
 * Before the tests: what was seen of the titles of a former run on this database (seen_memory) is not for this run's
 * titles, which have the same names.
 */
export default async function globalSetup(): Promise<void> {
  try {
    await query('DELETE FROM seen_memory')
  } catch { /* the unit tests alone: no database */ } finally {
    await db.end()
  }
}
