import { Loader } from "../components/Loader";
import { condition, degrees } from "./weather";
import type { WeatherState } from "./useWeather";
import "./conditions.css";

export function WeatherSummary({ city, data, fahrenheit }: WeatherState) {
  if (!city || !data) return <span>{city?.name ?? "Weather"}</span>;
  const c = data.current;
  const [icon, description] = condition(c.weather_code, !!c.is_day);
  return <><i className="sky-icon">{icon}</i><span>{city.name.split(",")[0]}</span>
    {degrees(c.temperature_2m, fahrenheit)}° {description}</>;
}

export function Conditions({ weather, compact = false }: { weather: WeatherState; compact?: boolean }) {
  const { city, data, fahrenheit, failed, retry } = weather;
  if (!city) return <p>Choose a city in Glance under Life → Weather.</p>;
  const warning = <p role="alert">{data ? "Showing saved forecast." : "Weather unavailable."}
    <button className="action" onClick={retry}>Retry</button></p>;
  if (!data) return failed ? warning : <Loader label="Loading forecast…" />;
  const { current: c, daily: d } = data;
  const temp = (value: number) => degrees(value, fahrenheit) + "°";
  const [icon, description] = condition(c.weather_code, !!c.is_day);
  const stats = [
    ["Feels like", temp(c.apparent_temperature)],
    ["Wind", Math.round(c.wind_speed_10m * (fahrenheit ? 0.621371 : 1)) + (fahrenheit ? " mph" : " km/h")],
    ["Humidity", c.relative_humidity_2m + "%"],
  ];
  if (!compact) stats.push(["UV max", d.uv_index_max[0]?.toFixed(0) ?? "—"],
    ["Sunrise", d.sunrise[0].slice(11, 16)], ["Sunset", d.sunset[0].slice(11, 16)]);
  return <div className="conditions">
    <div className="weather-now">
      {!compact && <><i className="sky-icon">{icon}</i><b>{temp(c.temperature_2m)}</b></>}
      <div>{compact ? <strong>{city.name}</strong> : <h2>{description}</h2>}
        <span>High {temp(d.temperature_2m_max[0])}　Low {temp(d.temperature_2m_min[0])}</span>
      </div>
    </div>
    <dl>{stats.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {failed && warning}
  </div>;
}
