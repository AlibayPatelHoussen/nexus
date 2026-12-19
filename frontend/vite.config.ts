import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { createHash } from 'crypto'
import { execSync } from 'child_process'

/**
 * /app-files.json: the files of this build (not the source maps), for the service worker to keep
 * the app when mangas are kept offline (public/sw.js); `version` changes with them.
 */
function offlineAppFiles(): Plugin {
  return {
    name: 'nexus-offline-app-files',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).filter((f) => f.startsWith('assets/') && !f.endsWith('.map')).sort()
      const version = createHash('sha256').update(files.join('\n')).digest('hex').slice(0, 16)
      this.emitFile({ type: 'asset', fileName: 'app-files.json', source: JSON.stringify({ version, files }) })
    },
  }
}

// Commit the UI was built from (compared with the backend's at runtime)
function gitCommit(): string {
  try { return execSync('git rev-parse --short=12 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() }
  catch { return process.env.NEXUS_COMMIT || 'dev' }
}

export default defineConfig({
  plugins: [react(), offlineAppFiles()],
  define: {
    __APP_COMMIT__: JSON.stringify(gitCommit()),
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      '/socket.io': {
        target: 'http://localhost:3001',
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    // hls.js (~580 kB) and pdf.js (~500 kB) are files of their own, loaded only by the player and the reader
    chunkSizeWarningLimit: 600,
    rolldownOptions: {
      output: {
        // The libraries every page needs, in files of their own: they stay in the browser's cache from one
        // version of Nexus to the next (only the app's own code changes), and load side by side. Only those
        // the shell itself uses: a library of one page (hls.js, pdf.js, xterm, lucide's icons…) stays with it.
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom|cookie|set-cookie-parser)[\\/]/ },
            { name: 'motion', test: /node_modules[\\/](framer-motion|motion-dom|motion-utils)[\\/]/ },
            { name: 'libs', test: /node_modules[\\/](@tanstack|axios|socket\.io-client|socket\.io-parser|engine\.io-client|engine\.io-parser|@socket\.io|tailwind-merge|clsx|zustand|react-hot-toast|goober)[\\/]/ },
          ],
        },
      },
    },
  },
})
