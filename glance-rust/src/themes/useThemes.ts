import { useLayoutEffect, useState } from "react";
import { builtIns, isBuiltIn, luminance, parseTheme, restoreThemes, type Theme } from "./theme";

const storageKey = "glance.themes.v1";

function loadThemes() {
  try {
    return restoreThemes(localStorage.getItem(storageKey));
  } catch {
    return restoreThemes(null);
  }
}

export function useThemes(override?: string) {
  const [{ themes, active }, setThemes] = useState(loadThemes);
  const displayed = themes.find(theme => theme.name === override) ?? active;

  useLayoutEffect(() => {
    const { style } = document.documentElement;
    for (const [token, color] of Object.entries(displayed.colors)) {
      style.setProperty(`--${token}`, color);
    }
    style.colorScheme = luminance(displayed.colors.bg) > 0.179 ? "light" : "dark";
  }, [displayed]);

  function save(themes: Theme[], active: Theme) {
    const custom = themes.filter((theme) => !isBuiltIn(theme.name));
    try {
      localStorage.setItem(storageKey, JSON.stringify({ custom, active: active.name }));
    } catch {
      return "Could not save your themes. Check available storage.";
    }
    setThemes({ themes, active });
    return null;
  }

  function selectTheme(name: string) {
    const theme = themes.find((item) => item.name === name);
    if (!theme) return "Theme not found.";
    return theme === active ? null : save(themes, theme);
  }

  function importTheme(json: string) {
    const theme = parseTheme(json, themes);
    if (typeof theme === "string") return theme;
    return save([...themes, theme], theme);
  }

  function removeTheme(name: string) {
    if (isBuiltIn(name)) return "Built-in themes cannot be removed.";
    const remaining = themes.filter((theme) => theme.name !== name);
    if (remaining.length === themes.length) return "Theme not found.";
    return save(remaining, active.name === name ? builtIns[0] : active);
  }

  return { themes, active, selectTheme, importTheme, removeTheme };
}
