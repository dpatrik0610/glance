import { useEffect, useRef, type CSSProperties } from "react";

type Slice = { color: string; value: number };
export type RingBurst = { id: string; color: string };

export function DiskRing({ slices = [], whole, value, format, caption, busy, inward, bursts = [], success }: {
  slices?: readonly Slice[];
  whole?: number;
  value: number;
  format: (value: number) => string;
  caption: string;
  busy?: boolean;
  inward?: boolean;
  bursts?: readonly RingBurst[];
  success?: boolean;
}) {
  const number = useRef<HTMLSpanElement>(null);
  const shown = useRef(0);
  const previousCaption = useRef(caption);
  useEffect(() => {
    const node = number.current;
    if (!node) return;
    if (previousCaption.current !== caption) shown.current = 0;
    previousCaption.current = caption;
    const from = shown.current;
    if (from === value || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      shown.current = value;
      node.textContent = format(value);
      return;
    }
    let frame = 0;
    const start = performance.now();
    function tick(now: number) {
      const progress = Math.min(1, (now - start) / 560);
      shown.current = from + (value - from) * (1 - (1 - progress) ** 3);
      const text = format(shown.current);
      if (node && node.textContent !== text) node.textContent = text;
      if (progress < 1) frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, format, caption]);

  const total = whole ?? slices.reduce((sum, slice) => sum + slice.value, 0);
  const gap = slices.filter(slice => slice.value > 0).length > 1 ? .45 : 0;
  let start = 0;

  return (
    <div className="disk-ring" data-busy={!!busy} data-success={!!success}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle className="disk-ring-track" cx="50" cy="50" r="44" />
        <g transform="rotate(-90 50 50)">
          {slices.map(({ value, color }) => {
            const share = total > 0 ? Math.min(100 - start, value / total * 100) : 0;
            const dash = Math.max(0, share - gap);
            const offset = -start;
            start += share;
            return <circle key={color} className="disk-ring-slice" pathLength="100" cx="50" cy="50" r="44"
              style={{ stroke: color, strokeDasharray: `${dash} ${100 - dash}`, strokeDashoffset: offset }} />;
          })}
        </g>
      </svg>
      {busy && <span className="disk-ring-comet" aria-hidden="true" />}
      {inward && <RingSparks color="var(--accent)" inward />}
      {bursts.map(burst => <RingSparks key={burst.id} color={burst.color} />)}
      <div className="disk-ring-copy">
        <strong aria-label={format(value)}><span ref={number} aria-hidden="true">{format(shown.current)}</span></strong>
        <span className="details">{caption}</span>
      </div>
    </div>
  );
}

function RingSparks({ color, inward }: { color: string; inward?: boolean }) {
  return <span aria-hidden="true" className={`disk-sparks${inward ? " disk-sparks-inward" : ""}`}>
    {Array.from({ length: 10 }, (_, index) => <i key={index} style={{
      "--spark-angle": `${index * 137.5}deg`,
      "--spark-delay": `${index % 5 * (inward ? 118 : 19)}ms`,
      "--spark-end": `${58 + index % 4 * 5}px`,
      backgroundColor: color,
    } as CSSProperties} />)}
  </span>;
}
