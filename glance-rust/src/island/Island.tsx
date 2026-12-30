import { invoke } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../Icon";
import { GlanceMark } from "../components/GlanceMark";
import { loadPageAccess } from "../layout/PageSettings";
import { resist } from "../motion/resistance";
import { usePlayers } from "../music/usePlayers";
import { useSpeedTest } from "../network/useSpeedTest";
import { generalKey, loadGeneral } from "../settings/general";
import { bytes, percent } from "../system/format";
import { AlertPill, useAlerts } from "../timer/TimerAlerts";
import { useThemes } from "../themes/useThemes";
import { Conditions, WeatherSummary } from "../weather/Conditions";
import { useWeather } from "../weather/useWeather";
import { LyricsWindow } from "./LyricsWindow";
import { ColorPanel, MusicPanel, NetworkPanel, StatsPanel } from "./Panels";
import { useLayout, useStats } from "./useIsland";
import { swipe } from "./swipe";
import "./island.css";

export default function Island({ detached }: { detached: boolean }) {
  const [revision, refresh] = useState(0);
  const [prefs, setPrefs] = useState(loadGeneral);
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--window-opacity", prefs.islandOpacity + "%");
  }, [prefs.islandOpacity]);
  useEffect(() => {
    function reload(event: StorageEvent) {
      if (event.key === generalKey || event.key === null) setPrefs(loadGeneral());
      if (event.key === "glance.pages" || event.key === "glance.themes.v1") refresh(n => n + 1);
    }
    window.addEventListener("storage", reload);
    return () => window.removeEventListener("storage", reload);
  }, []);
  if (detached) return <LyricsWindow key={revision} theme={prefs.islandTheme} />;
  return <Bar key={revision} prefs={prefs} />;
}

const labels = { cpu: "CPU", memory: "Memory", gpu: "GPU", network: "Network", music: "Now playing", weather: "Weather", color: "Color picker" };
type Panel = keyof typeof labels;

function Bar({ prefs }: { prefs: ReturnType<typeof loadGeneral> }) {
  useThemes(prefs.islandTheme);
  const [{ enabled }] = useState(loadPageAccess);
  const views: Panel[] = [];
  if (enabled("system-live")) views.push("cpu", "memory", "gpu");
  if (enabled("network")) views.push("network");
  if (enabled("music")) views.push("music");
  if (enabled("weather")) views.push("weather");
  if (enabled("color")) views.push("color");

  const [index, select] = useState(0);
  const [slide, setSlide] = useState<"left" | "right">();
  const [expanded, setExpanded] = useState(false);
  const [minimized, minimize] = useState(false);
  const [hover, setHover] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const picking = useRef(false);
  function dismiss() {
    if (picking.current) return;
    expand(false);
    setHover(false);
    minimize(true);
  }
  useEffect(() => {
    window.addEventListener("blur", dismiss);
    return () => window.removeEventListener("blur", dismiss);
  }, []);
  const current = views[index];
  const alerts = useAlerts();
  const watchSongs = prefs.songAlerts && enabled("music");
  const [song, setSong] = useState("");
  const showSong = watchSongs && !!song && !expanded && !hover;
  const notifying = alerts.length > 0 || showSong;
  const strip = !notifying && (minimized || (prefs.slimMaximized && maximized && !hover));
  const mode = expanded ? "expanded" : strip ? "strip" : "compact";
  const foreground = useLayout(mode, prefs.islandWidth, prefs.hideFullscreen, prefs.overtone && enabled("overtone") && !alerts.length);
  useEffect(() => {
    setMaximized(foreground === "maximized");
    if (foreground === "fullscreen" || foreground === "overtone") {
      expand(false);
      setHover(false);
    }
  }, [foreground]);
  const visible = foreground !== "overtone" && foreground !== "fullscreen" && mode !== "strip" && (!notifying || expanded);
  const media = usePlayers(watchSongs || (visible && current === "music"));
  const track = watchSongs && media.player?.playing && media.player.title
    ? [media.player.title, media.player.artist].filter(Boolean).join(" · ") : "";
  const previousTrack = useRef("");
  useEffect(() => {
    if (!watchSongs) previousTrack.current = "";
    if (!track || !previousTrack.current || previousTrack.current === track) {
      if (track) previousTrack.current = track;
      setSong("");
      return;
    }
    previousTrack.current = track;
    setSong(track);
    const timer = window.setTimeout(() => setSong(""), 4000);
    return () => clearTimeout(timer);
  }, [track, watchSongs]);
  const test = useSpeedTest();
  const weather = useWeather(visible && current === "weather");
  const monitoring = visible && current !== "weather" && current !== "music" && current !== "color";
  const { stats, history } = useStats(monitoring && enabled("system-live"), monitoring && enabled("network"));
  const island = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number }>(undefined);
  const dragged = useRef(false);
  const wheelTime = useRef(-Infinity);
  function releaseDrag() {
    drag.current = undefined;
    const bar = island.current;
    if (bar) {
      delete bar.dataset.pulling;
      bar.style.removeProperty("--pull");
    }
  }
  useLayoutEffect(() => {
    if (!visible) releaseDrag();
  }, [visible]);
  function cycle(step: number) {
    if (!step || views.length < 2) return;
    setSlide(step > 0 ? "left" : "right");
    select(i => (i + step + views.length) % views.length);
  }
  function expand(open: boolean) {
    setSlide(undefined);
    setExpanded(open);
  }
  function collapse() {
    if (expanded) expand(false);
    else minimize(true);
  }
  function reveal() {
    setHover(true);
    minimize(false);
  }

  return <div className="island-hit" hidden={foreground === "fullscreen"}
    onPointerDown={event => { if (event.target === event.currentTarget) dismiss(); }}
    onMouseEnter={notifying ? undefined : reveal} onMouseLeave={() => {
      setHover(false);
      if (!expanded && !document.hasFocus() && !drag.current) minimize(true);
    }}
    onKeyDown={event => { if (event.key === "Escape") collapse(); }}>
    <div ref={island} className="island" data-mode={mode} data-slide={slide}>
      {alerts.length ? <AlertPill alerts={alerts} fahrenheit={prefs.fahrenheit} /> :
        showSong ? <div className="island-head" role="status">
          <Icon name="music" /><span className="island-song">{song}</span>
          <button aria-label="Dismiss song" onClick={() => setSong("")}><Icon name="close" /></button>
        </div> :
        mode === "strip" ? <button className="island-strip" aria-label="Show top bar" onClick={reveal} /> :
        <div className="island-head" onWheel={event => {
          if (drag.current) return;
          if (event.timeStamp - wheelTime.current > 160) cycle(Math.sign(event.deltaY || event.deltaX));
          wheelTime.current = event.timeStamp;
        }}
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0) return;
            const button = (event.target as Element).closest("button");
            (button ?? event.currentTarget).setPointerCapture(event.pointerId);
            drag.current = { id: event.pointerId, x: event.screenX, y: event.screenY };
            dragged.current = false;
          }}
          onPointerMove={event => {
            const start = drag.current;
            const bar = island.current;
            if (!bar || start?.id !== event.pointerId) return;
            const dx = event.screenX - start.x;
            const dy = event.screenY - start.y;
            if (!dragged.current && Math.max(Math.abs(dx), Math.abs(dy)) < 5) return;
            if (!dragged.current) bar.dataset.pulling = "";
            dragged.current = true;
            const horizontal = Math.abs(dx) > Math.abs(dy);
            const x = horizontal ? resist(dx, views.length > 1 ? 80 : 16) : 0;
            const y = horizontal ? 0 : resist(dy, 6);
            bar.style.setProperty("--pull", `${x}px ${y}px`);
          }}
          onLostPointerCapture={event => {
            if (drag.current?.id === event.pointerId) releaseDrag();
          }}
          onPointerUp={event => {
            const start = drag.current;
            if (start?.id !== event.pointerId) return;
            releaseDrag();
            const direction = swipe(event.screenX - start.x, event.screenY - start.y);
            if (!direction) return;
            dragged.current = true;
            if (direction === "up") collapse();
            else if (direction === "down") expand(!!current);
            else cycle(direction === "left" ? 1 : -1);
          }}
          onClickCapture={event => { if (dragged.current && event.detail) event.stopPropagation(); }}>
          <button className="island-logo" title="Open Glance" aria-label="Open Glance"
            onClick={() => void invoke("island_open").catch(console.error)}><GlanceMark /></button>
          {views.length > 1 && <button className="island-prev" aria-label="Previous view" onClick={() => cycle(-1)}><Icon name="chevron" /></button>}
          {current ? <button className="island-summary" data-panel={current} aria-label={labels[current]}
            aria-expanded={expanded} onClick={() => expand(!expanded)}>
            <span key={current}>
              {current === "weather" ? <WeatherSummary {...weather} /> :
                current === "music" ? <><Icon name="music" /><span>{media.player?.title || media.player?.source || "Now playing"}</span></> :
                current === "color" ? <><Icon name="palette" />Color picker</> :
                current === "network" ? <><b>↓</b><span>{bytes(stats?.down, true)}</span>
                  <b>↑</b><span>{bytes(stats?.up, true)}</span></> :
                <><Icon name={current === "gpu" ? "monitor" : current} />{labels[current]}
                  <span>{percent(stats?.[current])}</span></>}
            </span>
          </button> : <span>Glance</span>}
          {views.length > 1 && <button aria-label="Next view" onClick={() => cycle(1)}><Icon name="chevron" /></button>}
          <button aria-label={expanded ? "Close panel" : "Minimize top bar"} onClick={collapse}><Icon name="chevron" /></button>
        </div>}
      {expanded && current && <section key={current} className="island-panel" aria-label={labels[current]}>
        {current === "weather" ? <Conditions weather={weather} compact /> :
          current === "music" ? <MusicPanel {...media} /> : current === "color" ? <ColorPanel onPicking={active => { picking.current = active; }} /> :
          current === "network" ? <NetworkPanel {...test} history={history} stats={stats} /> :
            <StatsPanel metric={current} history={history} stats={stats} />}
      </section>}
    </div>
  </div>;
}
