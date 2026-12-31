// PM2 Ecosystem Config — Nexus
const fs   = require('fs')
const path = require('path')

// Parse .env without dotenv dependency
const envVars = {}
try {
  const raw = fs.readFileSync(path.join(__dirname, 'backend/.env'), 'utf8')
  raw.split('\n').forEach(line => {
    const m = line.match(/^([^#=\s][^=]*)=(.*)$/)
    if (m) envVars[m[1].trim()] = m[2].trim()
  })
} catch (e) {}

module.exports = {
  apps: [
    {
      name:        'nexus-backend',
      script:      './dist/index.js',
      cwd:         '/opt/nexus/backend',
      instances:   1,
      exec_mode:   'fork',
      watch:       false,

      // Above this, pm2 starts Nexus again, which cuts everyone's films. An evening of comics, pictures for the
      // televisions and a new TV catalogue stays under 300 MB with what follows; it went past 1 GB before
      max_memory_restart: '500M',
      // Node sizes its memory on the machine's and lets old data pile up: it is told what it really has
      node_args: '--max-old-space-size=512',

      env_production: {
        NODE_ENV: 'production',
        // Pictures are converted outside Node's own memory: what they used goes back to the system at once
        MALLOC_ARENA_MAX:       '2',
        MALLOC_TRIM_THRESHOLD_: '131072',
        MALLOC_MMAP_THRESHOLD_: '131072',
        // Conversions and files share these threads (4 by default): a film being read never waits for a picture
        UV_THREADPOOL_SIZE:     '8',
        ...envVars,
      },

      out_file:    '/opt/nexus/logs/backend-out.log',
      error_file:  '/opt/nexus/logs/backend-error.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
      merge_logs:  true,

      autorestart:   true,
      restart_delay: 3000,
      max_restarts:  10,
      min_uptime:    '10s',
    },
  ],
}
