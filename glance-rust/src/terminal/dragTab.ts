import type { PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";

export function dragTab(event: ReactPointerEvent<HTMLButtonElement>, move: (index: number) => void) {
  if (event.button !== 0 || !event.isPrimary) return;
  const button: HTMLButtonElement = event.currentTarget;
  const tab = button.parentElement!;
  const strip = tab.parentElement!;
  const items = Array.from(strip.querySelectorAll<HTMLElement>(".closable-tab"));
  if (items.length < 2) return;

  const start = items.indexOf(tab);
  const bounds = strip.getBoundingClientRect();
  const origin = event.clientX;
  const scroll = strip.scrollLeft;
  const width = tab.offsetWidth;
  const stride = width + parseFloat(getComputedStyle(strip).columnGap);
  const left = items[0].offsetLeft - tab.offsetLeft;
  const last = items[items.length - 1];
  const right = last.offsetLeft + last.offsetWidth - tab.offsetLeft - width;
  let x = origin;
  let target = start;
  let frame = 0;
  let dragging = false;

  function preview() {
    frame = 0;
    if (!tab.isConnected || strip.children.length !== items.length) return finish(false);
    const edge = Math.min(32, bounds.width / 4);
    const speed = Math.max(-12, Math.min(12,
      (Math.min(0, x - bounds.left - edge) + Math.max(0, x - bounds.right + edge)) / 3));
    const previous = strip.scrollLeft;
    if (speed) strip.scrollLeft += speed;
    if (previous !== strip.scrollLeft) frame = requestAnimationFrame(preview);

    const dx = x - origin + strip.scrollLeft - scroll;
    const clamped = Math.max(left, Math.min(right, dx));
    tab.style.transform = `translateX(${clamped + 12 * Math.tanh((dx - clamped) / 60)}px)`;
    const leading = tab.offsetLeft + clamped + (dx > 0 ? width : 0);
    target = start;
    items.forEach((item, index) => {
      if (item === tab) return;
      const middle = item.offsetLeft + item.offsetWidth / 2;
      const shift = index < start && leading < middle ? stride :
        index > start && leading > middle ? -stride : 0;
      if (shift) target -= Math.sign(shift);
      item.style.transform = shift ? `translateX(${shift}px)` : "";
    });
  }

  function finish(commit: boolean) {
    listeners.abort();
    cancelAnimationFrame(frame);
    if (!dragging) return;
    dragging = false;
    const before = items.map(item => item.getBoundingClientRect().left);
    strip.classList.remove("is-reordering");
    tab.classList.remove("is-dragging");
    for (const item of items) item.style.transform = "";
    if (commit && target !== start) flushSync(() => move(target));
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    items.forEach((item, index) => {
      const delta = before[index] - item.getBoundingClientRect().left;
      if (delta) item.animate([{ transform: `translateX(${delta}px)` }, { transform: "none" }],
        { duration: 230, easing: "cubic-bezier(.2,.85,.3,1.08)" });
    });
  }

  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  button.setPointerCapture(event.pointerId);
  button.addEventListener("pointermove", e => {
    if (e.pointerId !== event.pointerId) return;
    x = e.clientX;
    if (!dragging) {
      if (Math.abs(x - origin) < 5) return;
      dragging = true;
      strip.classList.add("is-reordering");
      tab.classList.add("is-dragging");
    }
    if (!frame) frame = requestAnimationFrame(preview);
  }, options);
  button.addEventListener("pointerup", e => {
    if (e.pointerId !== event.pointerId) return;
    if (dragging) {
      x = e.clientX;
      cancelAnimationFrame(frame);
      preview();
      const suppress = (click: MouseEvent) => click.stopImmediatePropagation();
      button.addEventListener("click", suppress, { once: true, capture: true });
      setTimeout(() => button.removeEventListener("click", suppress, true), 0);
    }
    finish(true);
  }, options);
  button.addEventListener("lostpointercapture", () => finish(false), options);
}
