const rust = {
  name: "Rust",
  colors: {
    bg: "#191614",
    surface: "#231F1C",
    raised: "#302924",
    border: "#493A32",
    text: "#F9EFE3",
    muted: "#C0ADA0",
    accent: "#FF995E",
    "on-accent": "#2A1307",
    "accent-soft": "#41291E",
    success: "#9DD6A1",
    danger: "#FF8076",
  },
};

export type Theme = typeof rust;

const mint: Theme = {
  name: "Mint",
  colors: {
    bg: "#0B2419",
    surface: "#142D22",
    raised: "#1C3629",
    border: "#345041",
    text: "#E6EFE9",
    muted: "#9FB5A8",
    accent: "#7FD6A4",
    "on-accent": "#06140D",
    "accent-soft": "#1E3D2D",
    success: "#4CC37A",
    danger: "#FF766F",
  },
};

const flamingo: Theme = {
  name: "Flamingo",
  colors: {
    bg: "#1A0B2E",
    surface: "#24113A",
    raised: "#331F49",
    border: "#53355C",
    text: "#FBEAF3",
    muted: "#C9A3C0",
    accent: "#FF6EC7",
    "on-accent": "#2B0620",
    "accent-soft": "#452043",
    success: "#4FE3C1",
    danger: "#FF667A",
  },
};

export const builtIns = [rust, mint, flamingo];
const tokens = Object.keys(rust.colors);

export function isBuiltIn(name: string) {
  return builtIns.some((theme) => theme.name === name);
}

export function luminance(hex: string) {
  function linear(offset: number) {
    const s = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
}

function readable(foreground: string, background: string) {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateTheme(value: unknown, names: Set<string>): Theme | string {
  if (!isObject(value) || Object.keys(value).length !== 2 || !isObject(value.colors)) {
    return "A theme needs exactly two fields, name and colors.";
  }
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (!name || name.length > 32 || /\p{C}|\p{Zl}|\p{Zp}/u.test(name)) {
    return "Use a theme name of 1–32 printable characters.";
  }
  if (names.has(name.toLowerCase())) return "That theme name is already in use.";
  const colors = value.colors;
  for (const token of tokens) {
    const color = colors[token];
    if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) {
      return `Set ${token} to a six-digit hex color like #FF995E.`;
    }
  }
  if (Object.keys(colors).length !== tokens.length) return "Remove unrecognized color fields.";
  const palette = colors as Theme["colors"];
  for (const bg of ["bg", "surface", "raised", "accent-soft"] as const) {
    for (const fg of ["text", "muted", "accent", "success", "danger"] as const) {
      if (!readable(palette[fg], palette[bg])) {
        return `Increase contrast between ${fg} and ${bg} to at least 4.5:1.`;
      }
    }
  }
  if (!readable(palette["on-accent"], palette.accent)) {
    return "Increase contrast between on-accent and accent to at least 4.5:1.";
  }
  return { name, colors: palette };
}

function themeNames(themes: Theme[]) {
  return new Set(themes.map(({ name }) => name.toLowerCase()));
}

export function parseTheme(json: string, themes: Theme[]): Theme | string {
  if (json.length > 8192) return "Paste a single theme under 8,192 characters.";
  try {
    return validateTheme(JSON.parse(json), themeNames(themes));
  } catch {
    return "Paste valid theme JSON.";
  }
}

export function restoreThemes(json: string | null) {
  const themes = [...builtIns];
  const fallback = { themes, active: rust };
  if (!json) return fallback;
  let saved: unknown;
  try {
    saved = JSON.parse(json);
  } catch {
    return fallback;
  }
  if (!isObject(saved) || !Array.isArray(saved.custom)) return fallback;
  const names = themeNames(themes);
  for (const value of saved.custom) {
    const theme = validateTheme(value, names);
    if (typeof theme === "string") continue;
    themes.push(theme);
    names.add(theme.name.toLowerCase());
  }
  return { themes, active: themes.find((theme) => theme.name === saved.active) ?? rust };
}
