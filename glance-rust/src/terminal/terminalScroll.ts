import type { Terminal } from "@xterm/xterm";

export function attachTerminalScroll(term: Terminal, host: HTMLElement, onScrollback: (visible: boolean) => void) {
  const rail = document.createElement("input");
  rail.type = "range";
  rail.className = "cli-app-scroll";
  rail.title = "Drag to scroll the full-screen app";
  rail.setAttribute("aria-label", "Scroll full-screen app");
  rail.hidden = true;
  host.append(rail);

  function tracksWheel() {
    const mode = term.modes.mouseTrackingMode;
    return mode !== "none" && mode !== "x10";
  }

  // Alternate screens expose no history length. Send relative wheel steps through xterm.
  let previous = 100;
  function setPosition(value: number) {
    rail.valueAsNumber = value;
    previous = rail.valueAsNumber;
  }
  let scrolled = false;
  function checkPosition() {
    const buffer = term.buffer.active;
    const next = buffer.type === "normal" && buffer.viewportY < buffer.baseY;
    if (next === scrolled) return;
    scrolled = next;
    onScrollback(next);
  }
  const scroll = term.onScroll(checkPosition);
  const resize = term.onResize(checkPosition);
  const parsed = term.onWriteParsed(() => {
    checkPosition();
    const show = term.buffer.active.type === "alternate" && tracksWheel();
    if (rail.hidden === show) {
      rail.hidden = !show;
      if (show) setPosition(100);
    }
  });

  function sendWheel(deltaY: number, deltaMode: number) {
    const bounds = host.getBoundingClientRect();
    term.element?.dispatchEvent(new WheelEvent("wheel", {
      deltaY, deltaMode, cancelable: true,
      clientX: bounds.left + bounds.width / 2,
      clientY: bounds.top + bounds.height / 2,
    }));
  }
  rail.oninput = () => {
    const delta = rail.valueAsNumber - previous;
    previous = rail.valueAsNumber;
    for (let i = 0; i < Math.abs(delta); i++) sendWheel(Math.sign(delta), WheelEvent.DOM_DELTA_LINE);
  };
  rail.onpointerup = () => term.focus();

  function wheel(event: WheelEvent) {
    // Dragging already moved the thumb before dispatching synthetic wheel events.
    if (!rail.hidden && event.isTrusted && !event.shiftKey && event.deltaY) {
      setPosition(previous + Math.sign(event.deltaY));
    }
    if (event.target === rail) {
      event.preventDefault();
      sendWheel(event.deltaY, event.deltaMode);
    } else if (event.shiftKey && term.buffer.active.type === "normal" && tracksWheel()) {
      event.preventDefault();
      event.stopPropagation();
      term.scrollLines(Math.sign(event.deltaY || event.deltaX) * 3);
    }
  }
  host.addEventListener("wheel", wheel, { capture: true, passive: false });
  return () => {
    host.removeEventListener("wheel", wheel, true);
    scroll.dispose();
    resize.dispose();
    parsed.dispose();
    rail.remove();
  };
}
