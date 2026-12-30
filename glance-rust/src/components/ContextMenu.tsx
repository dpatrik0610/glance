import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import "./context-menu.css";

interface Anchor {
  source: HTMLElement;
  x: number;
  y: number;
}

export function useContextMenu<T>() {
  const [menu, setMenu] = useState<{ anchor: Anchor; target: T }>();

  function show(event: MouseEvent<HTMLElement>, target: T) {
    event.preventDefault();
    event.stopPropagation();
    const source = (event.target as Element).closest<HTMLElement>("button, input") ??
      event.currentTarget.querySelector("button") ?? event.currentTarget;
    const rect = source.getBoundingClientRect();
    const keyboard = !event.clientX && !event.clientY;
    setMenu({ target, anchor: { source,
      x: keyboard ? rect.left : event.clientX, y: keyboard ? rect.bottom : event.clientY } });
  }

  return {
    show, target: menu?.target,
    render: (label: string, children: ReactNode) => menu && (
      <ContextMenu anchor={menu.anchor} label={label} dismiss={() => setMenu(undefined)}>
        {children}
      </ContextMenu>
    ),
  };
}

function ContextMenu({ anchor, label, dismiss, children }: {
  anchor: Anchor;
  label: string;
  dismiss: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const menu = ref.current!;
    anchor.source.focus({ preventScroll: true });
    menu.showPopover();
    menu.style.left = `${Math.max(4, Math.min(anchor.x, innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(anchor.y, innerHeight - menu.offsetHeight - 4))}px`;
    menu.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    const close = () => menu.hidePopover();
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("resize", close);
      close();
    };
  }, [anchor]);

  return <div ref={ref} className="context-menu" popover="auto" role="group" aria-label={label}
    onToggle={event => { if (!event.currentTarget.matches(":popover-open")) dismiss(); }}
    onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}
    onClickCapture={event => {
      if ((event.target as Element).closest("button:enabled")) event.currentTarget.hidePopover();
    }}
    onKeyDown={event => {
      const menu = event.currentTarget;
      if (event.key === "Tab") return menu.hidePopover();
      const buttons = Array.from(menu.querySelectorAll<HTMLButtonElement>("button:enabled"));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const last = buttons.length - 1;
      const next = { ArrowDown: index === last ? 0 : index + 1, ArrowUp: index <= 0 ? last : index - 1,
        Home: 0, End: last }[event.key];
      if (next !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        buttons[next]?.focus();
      }
    }}>{children}</div>;
}
