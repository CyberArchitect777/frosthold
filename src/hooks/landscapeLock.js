// The whole game is landscape (2026-12-10). Helpers for phones and tablets.

// A phone or tablet (coarse main pointer). Desktops, even with a touch screen, are never blocked.
export function isTouchDevice() {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches
}

// iPhone or iPad (iPadOS reports itself as a Mac, but with touch points)
export function isIOS() {
  if (typeof navigator === 'undefined') return false
  return /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
}

// Running as an installed app: the manifest's orientation already locks it on Android
function isInstalledApp() {
  return !!window.matchMedia?.('(display-mode: standalone)').matches ||
    !!window.matchMedia?.('(display-mode: fullscreen)').matches
}

// In a browser tab on Android, full screen is what allows a landscape lock. Must be called from a
// tap (NEW GAME, CONTINUE, PLAY AGAIN, going into the 3D view). Does nothing on desktops, in the
// installed app, on iPhone (no full screen for pages) or if already full screen. Never throws.
export function lockLandscape() {
  try {
    if (!isTouchDevice() || isInstalledApp() || document.fullscreenElement) return
    const el = document.documentElement
    if (!el.requestFullscreen || !screen.orientation?.lock) return
    el.requestFullscreen({ navigationUI: 'hide' })
      .then(() => screen.orientation.lock('landscape'))
      .catch(() => {})
  } catch { /* not supported: the rotate prompt covers it */ }
}
