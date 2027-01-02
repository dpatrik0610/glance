import type { TerminalRequest } from "./useExplorer";
import { copyText } from "../components/CopyFeedback";
import { invoke } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Terminal, type ITheme } from "@xterm/xterm";
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Loader } from "../components/Loader";
import { Icon } from "../Icon";
import type { Theme } from "../themes/theme";
import { attachSmoothCaret } from "./smoothCaret";
import { isLocalFolder } from "./layout";
import { attachTerminalScroll } from "./terminalScroll";
import "@xterm/xterm/css/xterm.css";

export type ShellProfile = "powerShell" | "commandPrompt";
export type ScrollEdge = "oldest" | "latest";
export interface TerminalScroll {
  scrollTo(edge: ScrollEdge): void;
}

type Status = "starting" | { text: string; error?: boolean } | null;

function terminalTheme(colors: Theme["colors"]): ITheme {
  return {
    background: colors.bg + "00",
    foreground: colors.text,
    cursor: colors.accent,
    cursorAccent: colors["on-accent"],
    selectionBackground: colors.muted + "55",
    scrollbarSliderBackground: colors.muted + "70",
    scrollbarSliderHoverBackground: colors.accent + "BB",
    scrollbarSliderActiveBackground: colors.accent,
  };
}

async function writeInput(id: number, data: string, cancelled: () => boolean) {
  for (let start = 0; start < data.length && !cancelled();) {
    let end = Math.min(start + 4096, data.length);
    if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
    await invoke("terminal_write", { id, data: data.slice(start, end) });
    start = end;
  }
}

export function TerminalPane({ tab, focused, profile, directory, onDirectory, command, scriptId, theme, findOpen, onCloseFind, ref }: {
  tab: string;
  focused: boolean;
  profile: ShellProfile;
  directory: string;
  onDirectory: (directory: string) => void;
  command?: TerminalRequest["command"];
  scriptId?: string;
  theme: Theme["colors"];
  findOpen: boolean;
  onCloseFind: () => void;
  ref?: Ref<TerminalScroll>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const search = useRef<SearchAddon | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState(true);
  const [status, setStatus] = useState<Status>("starting");
  const [startDirectory] = useState(directory);

  useImperativeHandle(ref, () => ({
    scrollTo(edge) {
      const term = terminal.current;
      if (!term) return;
      if (edge === "oldest") term.scrollToTop();
      else term.scrollToBottom();
      term.focus();
    },
  }), []);

  useEffect(() => {
    const element = host.current!;
    const term = new Terminal({
      cursorBlink: false,
      cursorStyle: "bar",
      cursorWidth: 2,
      fontFamily: '"Cascadia Mono", Consolas, monospace',
      fontSize: 14,
      lineHeight: 1.15,
      scrollback: 2500,
      allowTransparency: true,
      disableStdin: true,
      linkHandler: { activate() {} },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    let lastDirectory = startDirectory;
    term.parser.registerOscHandler(9, data => {
      if (!data.startsWith("9;")) return false;
      const path = data.slice(2);
      if (isLocalFolder(path) && path !== lastDirectory) {
        lastDirectory = path;
        onDirectory(path);
      }
      return true;
    });
    const detachCaret = attachSmoothCaret(term, element);
    const detachScroll = attachTerminalScroll(term, element, setScrolled);
    terminal.current = term;
    let id: number | undefined;
    let opening = false;
    let disposed = false;
    let ended = false;
    let writes = Promise.resolve();
    let pendingSize: { cols: number; rows: number } | undefined;
    let resizing = false;

    function finish(text: string, error = false) {
      if (disposed || ended) return;
      ended = true;
      term.options.disableStdin = true;
      setStatus({ text, error });
    }

    const input = term.onData(data => {
      const session = id;
      if (session === undefined || ended) return;
      writes = writes.then(() => writeInput(session, data, () => disposed || ended)).catch(error => {
        finish(String(error), true);
        void invoke("terminal_close", { id: session }).catch(() => undefined);
      });
    });
    term.attachCustomKeyEventHandler(event => {
      if (event.type !== "keydown" || !event.ctrlKey || !event.shiftKey || event.altKey || !navigator.clipboard) {
        return true;
      }
      const key = event.key.toLowerCase();
      if (key === "c" && term.hasSelection()) {
        event.preventDefault();
        void copyText(term.getSelection());
        return false;
      }
      if (key === "v" && !term.options.disableStdin) {
        event.preventDefault();
        void navigator.clipboard.readText().then(text => {
          if (!disposed && !ended) term.paste(text);
        }).catch(() => {
          if (!disposed) setStatus({ text: "Could not read the clipboard.", error: true });
        });
        return false;
      }
      return true;
    });
    async function resizeTo(size: { cols: number; rows: number }) {
      if (id === undefined || disposed || ended) return;
      pendingSize = size;
      if (resizing) return;
      resizing = true;
      try {
        while (pendingSize && !disposed && !ended) {
          const next = pendingSize;
          pendingSize = undefined;
          await invoke("terminal_resize", { id, ...next });
        }
      } catch (error) {
        if (!disposed && !ended) setStatus({ text: String(error), error: true });
      } finally {
        resizing = false;
      }
    }
    const resize = term.onResize(size => { void resizeTo(size); });

    async function run(cols: number, rows: number) {
      try {
        const session = await invoke<number>("terminal_open", {
          profile, cols, rows, scriptId, directory: startDirectory || null,
          powershell: typeof command === "object" ? command.powershell : undefined,
        });
        id = session;
        if (disposed) {
          await invoke("terminal_close", { id: session });
          return;
        }
        if (typeof command === "string") await writeInput(session, command + "\r", () => disposed || ended);
        term.options.disableStdin = false;
        setStatus(null);
        if (term.cols !== cols || term.rows !== rows) {
          void resizeTo({ cols: term.cols, rows: term.rows });
        }
        while (!disposed) {
          const bytes = await invoke<ArrayBuffer>("terminal_read", { id: session });
          if (disposed) return;
          if (!bytes.byteLength) break;
          await new Promise<void>(resolve => term.write(new Uint8Array(bytes), resolve));
        }
        finish("Shell exited.");
      } catch (error) {
        finish(String(error), true);
        if (id !== undefined) void invoke("terminal_close", { id }).catch(() => undefined);
      }
    }

    const observer = new ResizeObserver(() => {
      if (!element.clientWidth || !element.clientHeight) return;
      const size = fit.proposeDimensions();
      if (!size) return;
      const cols = Math.min(size.cols, 500);
      const rows = Math.min(size.rows, 300);
      if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
      if (!opening) {
        opening = true;
        void run(cols, rows);
      }
    });
    observer.observe(element);

    return () => {
      disposed = true;
      observer.disconnect();
      input.dispose();
      resize.dispose();
      detachCaret();
      detachScroll();
      term.dispose();
      terminal.current = null;
      search.current = null;
      if (id !== undefined) void invoke("terminal_close", { id }).catch(() => undefined);
    };
  }, [startDirectory, profile, command, scriptId]);

  useEffect(() => {
    if (terminal.current) terminal.current.options.theme = terminalTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (focused && !findOpen) terminal.current?.focus();
  }, [focused, findOpen]);

  function find(text: string, previous = false, incremental = false) {
    if (!text) {
      search.current?.clearDecorations();
      setFound(true);
      return;
    }
    if (!search.current && terminal.current) {
      const addon = new SearchAddon();
      terminal.current.loadAddon(addon);
      search.current = addon;
    }
    if (search.current) {
      setFound(previous ? search.current.findPrevious(text) : search.current.findNext(text, { incremental }));
    }
  }

  return (
    <div className="cli-pane">
      {findOpen && (
        <form className="cli-field" onSubmit={event => { event.preventDefault(); find(query); }}>
          <input id={tab + "-find"} type="search" aria-label="Find in scrollback" placeholder="Find in scrollback" value={query}
            autoFocus autoComplete="off" spellCheck={false} onChange={event => {
              setQuery(event.target.value);
              find(event.target.value, false, true);
            }} onKeyDown={event => {
              if (event.key === "Escape") {
                event.preventDefault();
                onCloseFind();
                terminal.current?.focus();
              }
              if (event.key === "Enter" && event.shiftKey) {
                event.preventDefault();
                find(query, true);
              }
            }} />
          {!found && <span className="details" role="status">No matches</span>}
          <button type="button" className="cli-previous" aria-label="Previous match" title="Previous match (Shift+Enter)"
            disabled={!query} onClick={() => find(query, true)}><Icon name="chevron" /></button>
          <button type="submit" className="cli-next" aria-label="Next match" title="Next match (Enter)"
            disabled={!query}><Icon name="chevron" /></button>
        </form>
      )}
      <div className="cli-terminal" ref={host} />
      {scrolled && <button className="cli-jump cli-next" title="Jump to bottom (Ctrl+Shift+End)"
        aria-label="Jump to bottom" onClick={() => {
          terminal.current?.scrollToBottom();
          terminal.current?.focus();
        }}><Icon name="chevron" /></button>}
      {status === "starting" && <div className="cli-status"><Loader label="Starting shell…" /></div>}
      {status && status !== "starting" && <p className={status.error ? "cli-status danger" : "cli-status"}
        role={status.error ? "alert" : "status"}>{status.text}</p>}
    </div>
  );
}
