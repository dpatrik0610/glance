import { useRef, type HTMLAttributes } from "react";
import { resist } from "../motion/resistance";

export function useLyricsDrag(stopFollowing: () => void): HTMLAttributes<HTMLDivElement> {
  const drag = useRef<{ id: number; y: number; top: number; max: number; lastY: number; time: number; speed: number }>(undefined);
  const moved = useRef(false);

  return {
    onPointerDown(event) {
      moved.current = false;
      if (event.pointerType !== "mouse" || event.button !== 0) return;
      const box = event.currentTarget;
      if (event.clientX >= box.getBoundingClientRect().left + box.clientWidth) return;
      (event.target as Element).setPointerCapture(event.pointerId);
      box.scrollTo({ top: box.scrollTop, behavior: "instant" });
      drag.current = {
        id: event.pointerId, y: event.clientY, top: box.scrollTop, max: box.scrollHeight - box.clientHeight,
        lastY: event.clientY, time: event.timeStamp, speed: 0,
      };
    },
    onPointerMove(event) {
      const start = drag.current;
      if (start?.id !== event.pointerId) return;
      const delta = start.y - event.clientY;
      const box = event.currentTarget;
      if (!moved.current) {
        if (Math.abs(delta) < 5) return;
        moved.current = true;
        stopFollowing();
        box.dataset.dragging = "";
      }
      const target = start.top + delta;
      const top = Math.max(0, Math.min(start.max, target));
      box.scrollTo({ top, behavior: "instant" });
      box.style.setProperty("--overscroll", resist(top - target, 32) + "px");
      start.speed = (start.lastY - event.clientY) / Math.max(8, event.timeStamp - start.time);
      start.lastY = event.clientY;
      start.time = event.timeStamp;
    },
    onPointerUp(event) {
      const start = drag.current;
      if (start?.id !== event.pointerId || !moved.current || event.timeStamp - start.time > 70) return;
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const limit = event.currentTarget.clientHeight / 2;
      event.currentTarget.scrollBy({ top: resist(start.speed * 100, limit), behavior: "smooth" });
    },
    onLostPointerCapture(event) {
      if (drag.current?.id !== event.pointerId) return;
      drag.current = undefined;
      delete event.currentTarget.dataset.dragging;
      event.currentTarget.style.removeProperty("--overscroll");
    },
    onClickCapture(event) {
      if (event.detail && moved.current) event.stopPropagation();
    },
  };
}
