import os from 'os'
import path from 'path'
import fs from 'fs'

// Defaults for tests (CI may override JWT_SECRET)
process.env.JWT_SECRET ||= 'test_secret_for_jest_only_not_production'
// Never the library of an installed Nexus: config/database.ts reads backend/.env for what is not set here, and
// the tests add and delete accounts, titles, downloads… The base they run on is named on purpose, or is this one
process.env.DB_NAME ||= 'nexus_test'
// The tests' made-up push service (push subscriptions only go to the browsers' own)
process.env.PUSH_SERVICE_HOSTS ||= 'push.example.com'
process.env.MEDIA_ROOT   = path.join(os.tmpdir(), 'nexus-test-media')
process.env.TRANSCODE_IDLE_MS = '1500'
process.env.TRANSCODE_DIR = path.join(os.tmpdir(), 'nexus-test-hls')
fs.mkdirSync(process.env.MEDIA_ROOT, { recursive: true })
