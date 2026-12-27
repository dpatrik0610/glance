export interface Hsv {
  hue: number;
  saturation: number;
  value: number;
}

export function hexToHsv(hex: string): Hsv {
  const [red, green, blue] = [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const max = Math.max(red, green, blue);
  const difference = max - Math.min(red, green, blue);
  let hue = 0;
  if (difference) {
    if (max === red) hue = (green - blue) / difference;
    else if (max === green) hue = 2 + (blue - red) / difference;
    else hue = 4 + (red - green) / difference;
  }
  return {
    hue: (hue * 60 + 360) % 360,
    saturation: max ? difference / max : 0,
    value: max,
  };
}

export function hsvToHex({ hue, saturation, value }: Hsv): string {
  const channel = (offset: number) => {
    const position = (offset + hue / 60) % 6;
    const intensity = value * (1 - saturation * Math.max(0, Math.min(position, 4 - position, 1)));
    return Math.round(255 * intensity).toString(16).padStart(2, "0");
  };
  return "#" + channel(5) + channel(3) + channel(1);
}
