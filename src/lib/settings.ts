import { useSyncExternalStore } from 'react';

export interface Settings {
  theme: 'light' | 'sepia' | 'dark';
  fontSize: number; // EPUB reading size in px
  lineHeight: number;
  fontFamily: 'serif' | 'sans';
  darkPages: boolean; // invert PDF pages too in the dark theme (off: pages stay as printed)
  boardTheme: 'wood' | 'slate' | 'green' | 'paper';
  coordinates: boolean;
  engineLines: number;
  engineDepth: number;
  engineArrows: boolean;
  autoScroll: boolean;
}

const DEFAULTS: Settings = {
  theme: 'light',
  fontSize: 19,
  lineHeight: 1.65,
  fontFamily: 'serif',
  darkPages: false,
  boardTheme: 'wood',
  coordinates: true,
  engineLines: 3,
  engineDepth: 22,
  engineArrows: true,
  autoScroll: true,
};

const KEY = 'cbr.settings.v1';

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      // dimPages (on by default) was replaced by darkPages (off by default)
      const { dimPages: _old, ...saved } = JSON.parse(raw);
      void _old;
      return { ...DEFAULTS, ...saved };
    }
  } catch {
    /* ignore */
  }
  const prefersDark = typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches;
  return { ...DEFAULTS, theme: prefersDark ? 'dark' : 'light' };
}

let current = load();
const listeners = new Set<() => void>();

export function getSettings() {
  return current;
}

export function setSettings(patch: Partial<Settings>) {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

export function useSettings(): Settings {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

export const BOARD_THEMES: Record<Settings['boardTheme'], { light: string; dark: string; label: string }> = {
  wood: { light: '#f0d9b5', dark: '#b58863', label: 'Wood' },
  slate: { light: '#dee3e6', dark: '#8ca2ad', label: 'Slate' },
  green: { light: '#eeeed2', dark: '#769656', label: 'Green' },
  paper: { light: '#f4f1ea', dark: '#b9b3a6', label: 'Paper' },
};
