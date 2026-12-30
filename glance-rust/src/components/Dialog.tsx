import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { GlanceMark } from "./GlanceMark";
import "./dialog.css";

interface DialogProps {
  label: string;
  title: string;
  children: ReactNode;
  action?: string;
  onClose: () => void;
  onConfirm?: () => void;
}

export function Dialog({ label, title, children, action = "OK", onClose, onConfirm }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const detailId = useId();

  useLayoutEffect(() => { ref.current?.showModal(); }, []);

  async function finish(callback: () => void) {
    const dialog = ref.current;
    if (!dialog || dialog.dataset.closing) return;
    dialog.dataset.closing = "true";
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      await dialog.animate([{ opacity: 1, scale: 1 }, { opacity: 0, scale: .97 }],
        { duration: 140, easing: "ease-out", fill: "forwards" }).finished;
    }
    if (!dialog.isConnected) return;
    dialog.close();
    callback();
  }

  return (
    <dialog ref={ref} className="glance-dialog" data-danger={!!onConfirm}
      aria-labelledby={titleId} aria-describedby={detailId}
      onCancel={event => { event.preventDefault(); void finish(onClose); }}>
      <GlanceMark className="dialog-mark" />
      <div className="dialog-body">
        <div className="dialog-label">{label}</div>
        <div className="dialog-copy">
          <h2 id={titleId}>{title}</h2>
          <div className="dialog-detail" id={detailId}>{children}</div>
        </div>
        <div className="dialog-actions">
          {onConfirm && <button type="button" onClick={() => void finish(onClose)}>Cancel</button>}
          <button type="button" onClick={() => void finish(onConfirm ?? onClose)}>{action}</button>
        </div>
      </div>
    </dialog>
  );
}
