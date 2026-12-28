import { useId } from "react";

export function GlanceMark({ className }: { className?: string }) {
  const gradient = useId();
  return (
    <svg className={className} width="28" height="28" viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="100" y2="100">
          <stop stopColor="#ff9a6a" />
          <stop offset=".55" stopColor="#ff6a3d" />
          <stop offset="1" stopColor="#e8442a" />
        </linearGradient>
      </defs>
      <path d="M83.83 37.69A36 36 0 1 1 43.75 14.55" fill="none"
        stroke={`url(#${gradient})`} strokeWidth="15" strokeLinecap="round" />
      <circle className="glance-pupil" cx="57" cy="44" r="13" fill="#fff" />
    </svg>
  );
}

const paths = {
  menu: "M32 36.5h36m-36 13.5h36m-36 13.5h36",
  search: "M52 45.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0M55.25 55.25 68 68",
  close: "m33.5 33.5 33 33m0-33-33 33",
  gear: "M62 50a12 12 0 1 1-24 0 12 12 0 1 1 24 0M50 27.5v6m0 33v6M27.5 50h6m33 0h6M34 34l4.25 4.25m23.5 23.5L66 66m0-32-4.25 4.25m-23.5 23.5L34 66",
};

export function GlanceIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg className="glance-icon" width="26" height="26" viewBox="0 0 100 100" aria-hidden="true"
      fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path className="glance-icon-ring" d="M81.01 38.71A33 33 0 1 1 44.27 17.50"
        stroke="#ff6a3d" strokeWidth="8" pathLength="1" />
      <path d={paths[name]} stroke="currentColor" strokeWidth="7.5" />
    </svg>
  );
}
