import { createContext, useContext } from "react";

export const THEME_STORAGE_KEY = "netshare_theme";
export const VALID_THEMES = Object.freeze(["dark", "light"]);

export const ThemeContext = createContext({
  theme: "dark",
  isLight: false,
  isDark: true,
  setTheme: () => {},
  toggleTheme: () => {},
});

export function useTheme() {
  return useContext(ThemeContext);
}

export function normalizeTheme(value, fallback = "dark") {
  return value === "light" || value === "dark" ? value : fallback;
}

export function getInitialTheme() {
  if (typeof window === "undefined") {
    return "dark";
  }

  try {
    const stored = window.localStorage?.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") {
      return stored;
    }
  } catch {
    // Ignore storage access errors in restricted contexts.
  }

  if (typeof document !== "undefined") {
    const attrTheme = document.documentElement?.dataset?.theme;
    if (attrTheme === "light" || attrTheme === "dark") {
      return attrTheme;
    }
  }

  return "dark";
}

export function applyThemeToDocument(theme) {
  const next = normalizeTheme(theme, "dark");

  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.dataset.theme = next;
    document.documentElement.style.colorScheme = next;
  }

  if (typeof window !== "undefined") {
    try {
      window.localStorage?.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage quota or private-browsing errors.
    }
  }

  return next;
}
