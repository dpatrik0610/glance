import { useEffect, useRef, useState } from "react";
import { Icon } from "../Icon";
import { Page } from "../layout/Page";
import { Conditions } from "./Conditions";
import { useWeather } from "./useWeather";
import { condition, degrees, nextHours, searchCities, type City, type Forecast } from "./weather";
import "./weather.css";

function CitySearch({ pick, cancel }: { pick: (city: City) => void; cancel?: () => void }) {
  const [cities, setCities] = useState<City[]>([]);
  const [message, setMessage] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  return <div className="city-search">
    <form onSubmit={async event => {
      event.preventDefault();
      const query = String(new FormData(event.currentTarget).get("city")).trim();
      if (query.length < 2) return setMessage("Enter at least two characters.");
      request.current?.abort();
      const controller = request.current = new AbortController();
      setMessage("Searching…");
      setCities([]);
      try {
        const results = await searchCities(query, controller.signal);
        if (!controller.signal.aborted) {
          setCities(results);
          setMessage(results.length ? "" : "No cities found. Try another spelling.");
        }
      } catch {
        if (!controller.signal.aborted) setMessage("City search unavailable. Try again.");
      }
    }}>
      <input autoFocus required name="city" aria-label="City" placeholder="Search for a city" autoComplete="off"
        onChange={() => { request.current?.abort(); setCities([]); setMessage(""); }}
        onKeyDown={event => { if (event.key === "Escape") cancel?.(); }} />
      <button className="action"><Icon name="search" />Search</button>
      {cancel && <button type="button" onClick={cancel}>Cancel</button>}
    </form>
    {message && <p role="status">{message}</p>}
    {cities.map((city, i) => <button key={i} onClick={() => pick(city)}>{city.name}</button>)}
  </div>;
}

function Outlook({ data, fahrenheit }: { data: Forecast; fahrenheit: boolean }) {
  const hours = nextHours(data.hourly, data.current.time, fahrenheit);
  const temps = hours.map(h => h.temp);
  const low = Math.min(...temps);
  const span = Math.max(1, Math.max(...temps) - low);
  const d = data.daily;
  const min = Math.min(...d.temperature_2m_min);
  const range = Math.max(1, Math.max(...d.temperature_2m_max) - min);
  return <>
    <h2>Next 24 hours</h2>
    <div className="weather-hours">
      {hours.map(({ time, temp, rain }, i) => <div key={i}>
        <small>{rain ? rain + "%" : ""}</small>
        <div><span>{temp}°</span><i style={{ height: 16 + 54 * (temp - low) / span }} /></div>
        {i ? time.slice(11, 13) : "Now"}
      </div>)}
    </div>
    <h2>7-day forecast</h2>
    {d.time.map((date, i) => {
      const [icon, label] = condition(d.weather_code[i]);
      const lo = d.temperature_2m_min[i], hi = d.temperature_2m_max[i];
      const rain = d.precipitation_probability_max[i];
      return <div key={date} className="weather-day">
        <time dateTime={date}>{i ? new Date(date + "T12:00").toLocaleDateString(undefined, { weekday: "short" }) : "Today"}</time>
        <i className="sky-icon" title={label} aria-label={label}>{icon}</i><span>{label}</span>
        <small>{rain ? rain + "%" : ""}</small>
        <span>{degrees(lo, fahrenheit)}°</span>
        <div><i style={{ left: (lo - min) / range * 100 + "%", width: (hi - lo) / range * 100 + "%" }} /></div>
        {degrees(hi, fahrenheit)}°
      </div>;
    })}
  </>;
}

export default function WeatherPage() {
  const weather = useWeather();
  const [editing, edit] = useState(false);
  const { city, data, fahrenheit } = weather;
  return <Page title="Weather">
    <div className="weather-page">
      <header>
        <h2>{city?.name ?? "Choose your city"}</h2>
        {city && !editing && <button onClick={() => edit(true)}>Change city</button>}
        <button className="action" onClick={weather.toggle} title={fahrenheit ? "Switch to Celsius" : "Switch to Fahrenheit"}>
          {fahrenheit ? "°F" : "°C"}
        </button>
      </header>
      {(!city || editing) && <CitySearch pick={place => { weather.pick(place); edit(false); }}
        cancel={city ? () => edit(false) : undefined} />}
      {weather.unsaved && <p role="alert">Couldn’t save weather to this device.</p>}
      {city && <Conditions weather={weather} />}
      {data && <Outlook data={data} fahrenheit={fahrenheit} />}
      <footer>{data && <span>Local forecast · {data.current.time.replace("T", " ")}</span>}Weather by Open-Meteo</footer>
    </div>
  </Page>;
}
