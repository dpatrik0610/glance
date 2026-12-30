import "./spark.css";
import { useState } from "react";

export function Spark({ values, color, format }: {
  values: readonly (number | null)[];
  color: string;
  format: (value: number, index: number) => string;
}) {
  const [position, setPosition] = useState<number>();
  const samples = values.filter(v => v !== null);
  const min = Math.min(...samples);
  const range = Math.max(...samples) - min || 1;
  const x = (index: number) => 1 + 118 * index / Math.max(1, values.length - 1);
  const y = (value: number) => 27 - (value - min) / range * 24;
  let stroke = "";
  let area = "";
  values.forEach((value, i) => {
    if (value === null) return;
    const point = x(i).toFixed(2) + " " + y(value).toFixed(2);
    const start = values[i - 1] == null;
    stroke += (start ? "M" + point + "h0" : "L" + point);
    area += (start ? "M" + x(i) + " 30" : "") + "L" + point;
    if (values[i + 1] == null) area += "V30Z";
  });
  const index = Math.round((position ?? 1) * (values.length - 1));
  const selected = values[index];
  return (
    <div className="sparkline" style={{ color }}
      onPointerMove={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        setPosition(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)));
      }} onPointerLeave={() => setPosition(undefined)}>
      <svg viewBox="0 0 120 30" preserveAspectRatio="none" aria-hidden="true">
        <path d={area} fill="currentColor" opacity=".16" />
        <path d={stroke} stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round"
          strokeWidth="1.7" vectorEffect="non-scaling-stroke" />
        {position !== undefined && <path d={`M${x(index)} 0V30`} stroke="currentColor" vectorEffect="non-scaling-stroke" />}
      </svg>
      {position !== undefined && values.length > 0 && <span style={{ left: position * 100 + "%", translate: -position * 100 + "% 0" }}>
        {selected == null ? "—" : format(selected, index)}
      </span>}
    </div>
  );
}
