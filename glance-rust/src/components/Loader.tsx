export function Loader({ label }: { label: string }) {
  return (
    <span className="loader" role="status">
      <span className="loader-ring" aria-hidden="true" />
      {label}
    </span>
  );
}
