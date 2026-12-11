import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  // GitHub Pages serves from /<repo>/; the deploy workflow sets BASE_PATH
  base: process.env.BASE_PATH || '/',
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
