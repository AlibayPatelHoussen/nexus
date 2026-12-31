import { defineConfig } from 'vitest/config'
import { ink, rem } from './tools/css.ts'
import { forTelevisions, OLDEST } from './tools/televisions.ts'

export default defineConfig({
  // (where Nexus gives it: services/tv/web.ts)
  base: '/tele/',
  css: { postcss: { plugins: [ink(), rem()] } },
  plugins: [forTelevisions()],
  build: {
    target: 'esnext',
    cssTarget: [`chrome${OLDEST.chrome}`, 'safari7'],
    minify: false,
    // (it writes the older names of a style where they are needed)
    cssMinify: 'lightningcss',
    // (one file of styles, never written by the script)
    cssCodeSplit: false,
    modulePreload: false,
    assetsInlineLimit: 0,
    // (`minify`: else it is written once more after Babel, with words of the language it had taken out)
    rolldownOptions: { output: { format: 'iife', minify: false, entryFileNames: 'assets/nexus-[hash].js', assetFileNames: 'assets/[name]-[hash][extname]' } },
  },
  server: { port: 5174, proxy: { '/api': process.env.NEXUS || 'http://localhost:3001', '/msx': process.env.NEXUS || 'http://localhost:3001' } },
  test: { environment: 'jsdom', include: ['tests/**/*.test.{ts,tsx}'] },
})
