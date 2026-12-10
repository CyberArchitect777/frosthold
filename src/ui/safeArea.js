// Phones with rounded corners, a notch or a home bar report "safe area" insets (index.html sets
// viewport-fit=cover, so the page runs edge to edge). Anything pinned to a screen edge adds the
// inset for that edge, so it isn't cut off. The insets are 0 on desktops and most Android phones.
// Each returns a CSS length: n px from that edge of the safe area.
export const safeLeft   = n => `calc(${n}px + env(safe-area-inset-left, 0px))`
export const safeRight  = n => `calc(${n}px + env(safe-area-inset-right, 0px))`
export const safeTop    = n => `calc(${n}px + env(safe-area-inset-top, 0px))`
export const safeBottom = n => `calc(${n}px + env(safe-area-inset-bottom, 0px))`

// The 3D view's bottom status bar (ui/HUD.jsx): its height above the safe area. Touch controls and
// the enemy-side markers sit above it.
export const HUD_BAR_HEIGHT = 54
