import { create } from 'zustand';

export type UiTheme = 'paper' | 'slate' | 'celadon';

export interface ThemeMeta {
  id: UiTheme;
  label: string;
  swatch: string;
  ring: string;
}

export const THEMES: readonly ThemeMeta[] = [
  { id: 'paper', label: '米色', swatch: '#EFE9DC', ring: '#1E3A5F' },
  { id: 'slate', label: '青灰', swatch: '#222D3A', ring: '#3B9EFF' },
  { id: 'celadon', label: '青瓷', swatch: '#DCEBE7', ring: '#1C5D58' },
] as const;

const KEY = 'yueluo.theme';

function readSaved(): UiTheme {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === 'paper' || raw === 'slate' || raw === 'celadon') return raw;
  } catch {
    /* ignore */
  }
  return 'paper';
}

export function applyThemeDom(theme: UiTheme): void {
  document.documentElement.dataset.theme = theme;
}

export function initTheme(): UiTheme {
  const t = readSaved();
  applyThemeDom(t);
  return t;
}

interface ThemeState {
  theme: UiTheme;
  setTheme: (theme: UiTheme) => void;
  cycleTheme: () => void;
}

export const useTheme = create<ThemeState>((set, get) => ({
  theme: readSaved(),
  setTheme(theme) {
    applyThemeDom(theme);
    try {
      localStorage.setItem(KEY, theme);
    } catch {
      /* ignore */
    }
    set({ theme });
  },
  cycleTheme() {
    const order: UiTheme[] = ['paper', 'slate', 'celadon'];
    const next = order[(order.indexOf(get().theme) + 1) % order.length];
    get().setTheme(next);
  },
}));
