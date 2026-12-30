export function SplitDivider({ stacked, ratio, onChange, onResizing }: {
  stacked: boolean;
  ratio: number;
  onChange: (ratio: number) => void;
  onResizing: (active: boolean) => void;
}) {
  function resize(value: number) {
    onChange(Math.max(20, Math.min(80, Math.round(value))));
  }

  return <div className="cli-divider" role="separator" aria-label="Resize panes" tabIndex={0}
    aria-orientation={stacked ? "horizontal" : "vertical"} aria-valuemin={20} aria-valuemax={80}
    aria-valuenow={ratio} onDoubleClick={() => onChange(50)}
    onKeyDown={event => {
      if (event.key === (stacked ? "ArrowUp" : "ArrowLeft")) resize(ratio - 5);
      else if (event.key === (stacked ? "ArrowDown" : "ArrowRight")) resize(ratio + 5);
      else return;
      event.preventDefault();
    }}
    onPointerDown={event => {
      if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onGotPointerCapture={() => onResizing(true)} onLostPointerCapture={() => onResizing(false)}
    onPointerMove={event => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
      resize(100 * (stacked ? (event.clientY - bounds.top) / bounds.height : (event.clientX - bounds.left) / bounds.width));
    }} />;
}
