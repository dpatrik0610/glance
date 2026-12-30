import { useState } from "react";
import { CitySearch } from "../weather/CitySearch";
import { useWeather } from "../weather/useWeather";

export function WeatherSettings() {
  const weather = useWeather(false);
  const [editing, edit] = useState(false);
  return <section className="page-settings" id="settings-weather" tabIndex={-1}>
    <h2>Weather</h2>
    <div className="general-row">
      <span>Hometown<small className="details">{weather.city?.name ?? "Choose a location for forecasts"}</small></span>
      <button className="action" aria-expanded={editing} onClick={() => edit(!editing)}>{editing ? "Cancel" : weather.city ? "Change" : "Set city"}</button>
    </div>
    {editing && <CitySearch pick={city => { weather.pick(city); edit(false); }} />}
    <label className="general-row">
      <span>Fahrenheit and mph</span>
      <input type="checkbox" role="switch" checked={weather.fahrenheit} onChange={weather.toggle} />
    </label>
    {weather.unsaved && <p className="danger" role="alert">Couldn’t save weather preferences.</p>}
  </section>;
}
