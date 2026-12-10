import { create } from 'zustand'
import { persist } from 'zustand/middleware'

// Player options, kept apart from the game save so they survive NEW GAME
// and loading a save file. Edited on the Options screen (ui/Options.jsx).
export const FOV_MIN = 70, FOV_MAX = 130, FOV_DEFAULT = 110

export const useSettings = create(
  persist(
    (set) => ({
      soundStyle: 'recorded',          // 'recorded' | 'classic' (see game/audio.js)
      setSoundStyle: soundStyle => set({ soundStyle }),
      fov: 110,                        // 3D field of view, degrees across (FOV_MIN–FOV_MAX; see game/engine.js fovFor)
      setFov: fov => set({ fov }),
    }),
    { name: 'frosthold-settings', version: 1 },
  ),
)
