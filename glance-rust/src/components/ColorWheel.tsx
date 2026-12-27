import type { PointerEvent } from "react";
import { hsvToHex, type Hsv } from "./color";
import "./color-wheel.css";

const controls = [
  { channel: "hue", label: "Hue", max: 359 },
  { channel: "saturation", label: "Saturation", max: 100 },
  { channel: "value", label: "Brightness", max: 100 },
] as const;

export function ColorWheel({ color, onChange }: { color: Hsv; onChange: (color: Hsv) => void }) {
  const angle = color.hue * Math.PI / 180;
  const hex = hsvToHex(color);

  function pick(event: PointerEvent<HTMLDivElement>) {
    const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - left) / width * 2 - 1;
    const y = (event.clientY - top) / height * 2 - 1;
    const saturation = Math.min(1, Math.hypot(x, y));
    const hue = saturation ? (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360 : color.hue;
    onChange({ ...color, hue, saturation });
  }

  return (
    <div className="color-picker">
      <div className="color-wheel" aria-hidden="true"
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          pick(event);
        }}
        onPointerMove={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(event);
        }}>
        <div className="color-wheel-shade" style={{ opacity: 1 - color.value }} />
        <div className="color-wheel-marker" style={{
          backgroundColor: hex,
          left: (50 + Math.sin(angle) * color.saturation * 50) + "%",
          top: (50 - Math.cos(angle) * color.saturation * 50) + "%",
        }} />
      </div>
      <div className="color-wheel-controls">
        {controls.map(({ channel, label, max }) => {
          const scale = channel === "hue" ? 1 : 100;
          return (
            <label key={channel}>
              {label}
              <input type="range" min={0} max={max} value={Math.min(max, Math.round(color[channel] * scale))}
                onChange={event => onChange({ ...color, [channel]: event.target.valueAsNumber / scale })} />
            </label>
          );
        })}
        <span className="color-wheel-preview">
          <span aria-hidden="true" style={{ backgroundColor: hex }} />{hex.toUpperCase()}
        </span>
      </div>
    </div>
  );
}
