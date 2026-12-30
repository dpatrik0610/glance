import { hexToHsv, hsvToHex } from "../components/color";

function toHex(rgb: number[]) {
  return "#" + rgb.map(c => Math.round(c).toString(16).padStart(2, "0")).join("").toUpperCase();
}

export function parseColor(input: string) {
  const text = input.trim();
  const hex = text.match(/^#?([a-f\d]{3}|[a-f\d]{6})$/i)?.[1];
  if (hex) return "#" + (hex.length === 3 ? hex.replace(/./g, "$&$&") : hex).toUpperCase();
  const body = text.match(/^rgb\((.*)\)$/i)?.[1].trim() ?? text;
  const channels = body.split(/\s*,\s*|\s+/);
  if (channels.length === 3 && channels.every(c => /^\d{1,3}$/.test(c) && Number(c) <= 255))
    return toHex(channels.map(Number));
}

function oklch([r, g, b]: number[]) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const blue = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const chroma = Math.hypot(a, blue);
  const hue = chroma < 0.0001 ? 0 : (Math.atan2(blue, a) * 180 / Math.PI + 360) % 360;
  return `oklch(${(lightness * 100).toFixed(1)}% ${chroma.toFixed(3)} ${hue.toFixed(1)})`;
}

function percent(n: number) {
  return Math.round(n * 100) + "%";
}

export function grade(ratio: number) {
  return ratio >= 7 ? "AAA" : ratio >= 4.5 ? "AA" : ratio >= 3 ? "AA large" : "Fail";
}

export function describeColor(hex: string) {
  const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const linear = rgb.map(n => n / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  const contrast = { white: 1.05 / (luminance + 0.05), black: (luminance + 0.05) / 0.05 };
  const hsv = hexToHsv(hex);
  const lightness = hsv.value * (1 - hsv.saturation / 2);
  const saturation = lightness === 0 || lightness === 1 ? 0 :
    (hsv.value - lightness) / Math.min(lightness, 1 - lightness);
  const cmyk = [...rgb.map(c => hsv.value ? 1 - c / (255 * hsv.value) : 0), 1 - hsv.value];
  const formats = {
    HEX: hex,
    RGB: `rgb(${rgb.join(", ")})`,
    HSL: `hsl(${Math.round(hsv.hue)}, ${percent(saturation)}, ${percent(lightness)})`,
    HSV: `hsv(${Math.round(hsv.hue)}, ${percent(hsv.saturation)}, ${percent(hsv.value)})`,
    OKLCH: oklch(linear),
    CMYK: `cmyk(${cmyk.map(percent).join(", ")})`,
  };

  const rotate = (...degrees: number[]) => degrees.map(d =>
    hsvToHex({ ...hsv, hue: (hsv.hue + d + 360) % 360 }).toUpperCase());
  const mix = (to: number, amount: number) => toHex(rgb.map(c => c + (to - c) * amount));
  const palettes = {
    Complementary: rotate(0, 180),
    Analogous: rotate(-60, -30, 0, 30, 60),
    Triadic: rotate(0, 120, 240),
    "Split complementary": rotate(0, 150, 210),
    Tetradic: rotate(0, 90, 180, 270),
    Monochromatic: [0.9, 0.75, 0.6, 0.45, 0.3, 0.15].map(l => {
      const value = l + saturation * Math.min(l, 1 - l);
      return hsvToHex({ hue: hsv.hue, value, saturation: 2 * (1 - l / value) }).toUpperCase();
    }),
    "Tints & shades": [mix(255, .75), mix(255, .5), mix(255, .25), hex, mix(0, .25), mix(0, .5), mix(0, .75)],
  };
  return { formats, contrast, palettes };
}
