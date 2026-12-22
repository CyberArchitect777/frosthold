import { create } from 'zustand'
import { persist } from 'zustand/middleware'

// Player options, kept apart from the game save so they survive NEW GAME
// and loading a save file. Edited on the Options screen (ui/Options.jsx).
export const FOV_MIN = 70, FOV_MAX = 130, FOV_DEFAULT = 90

export const useSettings = create(
  persist(
    (set) => ({
      soundStyle: 'recorded',          // 'recorded' | 'classic' (see game/audio.js)
      setSoundStyle: soundStyle => set({ soundStyle }),
      fov: FOV_DEFAULT,                     // 3D field of view, degrees across (FOV_MIN–FOV_MAX; see game/engine.js fovFor)
      setFov: fov => set({ fov }),
      terrain: 'flat',                 // 'flat' | 'mountains': the ground for NEW games (see game/terrain.js)
      setTerrain: terrain => set({ terrain }),
    }),
    {
      name: 'frosthold-settings',
      version: 2,
      // v2: the default field of view went from 110 to 90 (owner, 2026-12-22). The old default was
      // stored on every device, so a stored 110 moves too; any other choice is kept.
      migrate: s => ({ ...s, fov: s.fov === 110 ? FOV_DEFAULT : s.fov }),
    },
  ),
)
