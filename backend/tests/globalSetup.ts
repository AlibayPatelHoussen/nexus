import './setupEnv'
import { db, query } from '../src/config/database'

/**
 * Before the tests: what was seen of the titles of a former run on this database (seen_memory) is not for this run's
 * titles, which have the same names. Its downloads too: emptied by one suite, the table lost those of the suites that
 * run at the same time.
 */
export default async function globalSetup(): Promise<void> {
  try {
    await query('DELETE FROM seen_memory')
    await query('DELETE FROM downloads')
  } catch { /* the unit tests alone: no database */ } finally {
    await db.end()
  }
}
