import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { execFileSync } from 'node:child_process'

// The date and time (UTC) of the commit being built, shown on the title and Options screens
// (src/buildInfo.js). A build with uncommitted changes adds "+ changes"; without git, "unknown".
function commitDate() {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } }).trim()
  try {
    const date = git('log', '-1', '--date=format-local:%d %b %Y %H:%M UTC', '--format=%cd')
    // Vite writes a temporary copy of this file next to it while loading it: not a change (I59)
    return git('status', '--porcelain', '--', '.', ':!vite.config.js.timestamp-*') ? `${date} + changes` : date
  } catch {
    return 'unknown'
  }
}

export default defineConfig({
  // GitHub Pages serves from /<repo>/; the deploy workflow sets BASE_PATH
  base: process.env.BASE_PATH || '/',
  define: { __COMMIT_DATE__: JSON.stringify(commitDate()) },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icons/*.png', 'icons/*.svg', '*.svg'],
      manifest: {
        name: 'Frosthold',
        short_name: 'Frosthold',
        description: "A browser-based PWA inspired by Mike Singleton's 1989 classic Midwinter",
        categories: ['games'],
        // Installed app: no browser bars and no phone status bar (Android). Browsers that don't support
        // full screen for apps (iPhone, desktop Chrome) fall back to standalone.
        display: 'fullscreen',
        orientation: 'landscape', // the whole game is landscape; a browser tab shows a rotate prompt instead
        background_color: '#0a1628',
        theme_color: '#1e3a5f',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          // Same art; the hut and peaks sit inside the central safe zone, so phones may crop it to a shape
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,svg,woff2,mp3}'],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: { cacheName: 'google-fonts-cache' }
          }
        ]
      }
    })
  ],
  build: {
    target: 'esnext',
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
          react: ['react', 'react-dom'],
          zustand: ['zustand']
        }
      }
    }
  }
})
