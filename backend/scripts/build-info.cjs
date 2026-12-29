// Writes dist/build-info.json after `tsc`, so the running backend can report exactly which code it is running (git
// commit, build date) and give the televisions the Android app of that very code (services/tv/android.ts).
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const git = (...args) => {
  try { return execFileSync('git', args, { cwd: path.join(__dirname, '../..'), stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() } catch { return '' }
}

const info = {
  commit: git('rev-parse', '--short=12', 'HEAD') || process.env.NEXUS_COMMIT || 'unknown',
  builtAt: new Date().toISOString(),
  // The app's sources as Git knows them, and the repository whose releases hold it built (.github/workflows/ci.yml)
  tvAndroid: git('rev-parse', 'HEAD:app-tv/android').slice(0, 12) || null,
  repository: /github\.com[:/]([\w.-]+\/[\w.-]+?)(\.git)?$/.exec(git('remote', 'get-url', 'origin'))?.[1] ?? null,
}

const out = path.join(__dirname, '..', 'dist', 'build-info.json')
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, JSON.stringify(info, null, 2))
console.log(`build-info: ${info.commit}`)
