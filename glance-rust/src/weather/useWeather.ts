import { useEffect, useState } from "react";
import { forecast, validCity, validForecast, type City, type Forecast } from "./weather";

const key = "glance.weather";
const lifetime = 15 * 60_000;
type Weather = { city?: City; fahrenheit: boolean; data?: Forecast; updated?: number };

function read(): Weather {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (validCity(saved?.city)) {
      const prefs = { city: saved.city, fahrenheit: saved.fahrenheit === true };
      if (validForecast(saved.data) && Number.isFinite(saved.updated) && saved.updated <= Date.now())
        return { ...prefs, data: saved.data, updated: saved.updated };
      return prefs;
    }
    return { fahrenheit: saved?.fahrenheit === true };
  } catch { /* Start with city search if stored data is unreadable. */ }
  return { fahrenheit: false };
}

export function useWeather(active = true) {
  const [weather, setWeather] = useState(read);
  const [failed, setFailed] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const { city, updated = 0 } = weather;

  function save(next: Weather) {
    setWeather(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setUnsaved(false);
    } catch { setUnsaved(true); }
  }

  useEffect(() => {
    if (!active) setWeather(read());
    function sync(event: StorageEvent) {
      if (event.key === key || event.key === null) {
        setWeather(read());
        setFailed(false);
      }
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [active]);

  useEffect(() => {
    if (!active || !city) return;
    let controller: AbortController | undefined;
    let timer: number;
    async function refresh() {
      if (!city || document.hidden) return;
      controller = new AbortController();
      const { signal } = controller;
      try {
        const data = await forecast(city, signal);
        if (!signal.aborted) {
          setFailed(false);
          save({ ...weather, data, updated: Date.now() });
        }
      } catch {
        if (!signal.aborted) {
          setFailed(true);
          timer = window.setTimeout(refresh, lifetime);
        }
      }
    }
    function schedule() {
      controller?.abort();
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(refresh, Math.max(0, updated + lifetime - Date.now()));
    }
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      controller?.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [active, weather]);

  return { ...weather, failed, unsaved,
    pick(city: City) { setFailed(false); save({ city, fahrenheit: weather.fahrenheit }); },
    toggle() { save({ ...weather, fahrenheit: !weather.fahrenheit }); },
    retry() { setFailed(false); setWeather({ ...weather, updated: 0 }); },
  };
}

export type WeatherState = ReturnType<typeof useWeather>;
