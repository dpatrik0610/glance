import type { Terminal } from "@xterm/xterm";

export function attachSmoothCaret(terminal: Terminal, host: HTMLElement) {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const caret = document.createElement("span");
  caret.className = "cli-caret";
  caret.setAttribute("aria-hidden", "true");
  caret.hidden = true;
  host.append(caret);

  let previous: { left: number; top: number; line: number } | undefined;

  function reset() {
    previous = undefined;
    caret.hidden = true;
  }

  const render = terminal.onRender(() => {
    const buffer = terminal.buffer.active;
    if (reducedMotion.matches || document.activeElement !== terminal.textarea
      || buffer.type !== "normal" || buffer.viewportY !== buffer.baseY) {
      reset();
      return;
    }

    // The DOM renderer replaces cursor cells as it redraws. Keep the animated bar separate.
    const cursor = host.querySelector(".xterm-cursor-bar:not(.xterm-cursor-blink)");
    if (!cursor) {
      reset();
      return;
    }

    const bounds = cursor.getBoundingClientRect();
    const origin = host.getBoundingClientRect();
    const left = bounds.left - origin.left;
    const top = bounds.top - origin.top;
    const line = buffer.baseY + buffer.cursorY;
    const glide = previous?.line === line && previous.top === top
      && Math.abs(previous.left - left) <= bounds.height * 2;
    caret.classList.toggle("cli-caret-glide", glide);
    caret.style.height = bounds.height + "px";
    caret.style.translate = `${left}px ${top}px`;
    caret.hidden = false;
    previous = { left, top, line };
  });

  host.addEventListener("focusout", reset);
  reducedMotion.addEventListener("change", reset);

  return () => {
    render.dispose();
    host.removeEventListener("focusout", reset);
    reducedMotion.removeEventListener("change", reset);
    caret.remove();
  };
}
