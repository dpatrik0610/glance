import { GlanceMark } from "./GlanceMark";

export function Loader({ label }: { label: string }) {
  return (
    <span className="loader" role="status">
      <GlanceMark className="loader-ring" />
      {label}
    </span>
  );
}
