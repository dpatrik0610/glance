import { Loader } from "../components/Loader";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../Icon";
import { searchCities, type City } from "./weather";
import "./weather.css";

export function CitySearch({ pick, cancel }: { pick: (city: City) => void; cancel?: () => void }) {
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
    {message && <p role="status">{message === "Searching…" ? <Loader label={message} /> : message}</p>}
    {cities.map((city, i) => <button key={i} onClick={() => pick(city)}>{city.name}</button>)}
  </div>;
}
