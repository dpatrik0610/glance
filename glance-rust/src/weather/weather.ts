export type City = { name: string; latitude: number; longitude: number };

export function validCity(city: City) {
  return typeof city?.name === "string" && Number.isFinite(city.latitude) && Math.abs(city.latitude) <= 90
    && Number.isFinite(city.longitude) && Math.abs(city.longitude) <= 180;
}

async function request(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) });
  if (!response.ok) throw new Error("Open-Meteo unavailable");
  return response.json();
}

export async function searchCities(name: string, signal: AbortSignal): Promise<City[]> {
  const params = new URLSearchParams({ name, count: "5" });
  const { results = [] } = await request("https://geocoding-api.open-meteo.com/v1/search?" + params, signal);
  return results.filter(validCity).map(({ name, admin1, country, latitude, longitude }: City & { admin1?: string; country?: string }) =>
    ({ name: [...new Set([name, admin1, country].filter(Boolean))].join(", "), latitude, longitude }));
}

export type Forecast = {
  current: { time: string; temperature_2m: number; apparent_temperature: number; relative_humidity_2m: number;
    wind_speed_10m: number; weather_code: number; is_day: number };
  hourly: { time: string[]; temperature_2m: number[]; precipitation_probability: (number | null)[] };
  daily: { time: string[]; temperature_2m_min: number[]; temperature_2m_max: number[]; weather_code: number[];
    precipitation_probability_max: (number | null)[]; uv_index_max: (number | null)[]; sunrise: string[]; sunset: string[] };
};

const current = "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day";
const hourly = "temperature_2m,precipitation_probability";
const daily = "temperature_2m_min,temperature_2m_max,weather_code,precipitation_probability_max,uv_index_max,sunrise,sunset";

function validSeries(data: Record<string, unknown>, fields: string, size: number) {
  return ["time", ...fields.split(",")].every(key => {
    const values = data?.[key];
    return Array.isArray(values) && values.length === size && values.every(value =>
      ["time", "sunrise", "sunset"].includes(key) ? typeof value === "string" :
        Number.isFinite(value) || (value === null && /^(precipitation|uv)/.test(key)));
  });
}

export function validForecast(data: Forecast) {
  return typeof data?.current?.time === "string" &&
    current.split(",").every(key => Number.isFinite(data.current[key as keyof Forecast["current"]])) &&
    validSeries(data.hourly, hourly, 7 * 24) && validSeries(data.daily, daily, 7);
}

export async function forecast(city: City, signal: AbortSignal): Promise<Forecast> {
  const params = new URLSearchParams({ latitude: String(city.latitude), longitude: String(city.longitude),
    timezone: "auto", forecast_days: "7", current, hourly, daily });
  const data = await request("https://api.open-meteo.com/v1/forecast?" + params, signal);
  if (!validForecast(data)) throw new Error("Incomplete forecast");
  return data;
}

export function condition(code: number, day = true) {
  if (code === 0) return [day ? "☀" : "☾", "Clear"];
  if (code === 1 || code === 2) return [day ? "⛅︎" : "☁", code === 1 ? "Mostly clear" : "Partly cloudy"];
  if (code === 3) return ["☁", "Overcast"];
  if (code === 45 || code === 48) return ["≋", "Fog"];
  if (code >= 51 && code <= 57) return ["☂", "Drizzle"];
  if (code >= 61 && code <= 67) return ["☂", "Rain"];
  if (code >= 71 && code <= 77) return ["❄", "Snow"];
  if (code >= 80 && code <= 82) return ["☂", "Showers"];
  if (code === 85 || code === 86) return ["❄", "Snow showers"];
  if (code >= 95) return ["⚡︎", "Thunderstorm"];
  return ["·", "Unknown"];
}

export function degrees(celsius: number, fahrenheit: boolean) {
  const value = fahrenheit ? celsius * 1.8 + 32 : celsius;
  return Math.sign(value) * Math.round(Math.abs(value));
}

export function nextHours(hours: Forecast["hourly"], now: string, fahrenheit: boolean) {
  const start = Math.max(0, hours.time.findIndex(time => time.startsWith(now.slice(0, 13))));
  return hours.time.slice(start, start + 24).map((time, i) => ({
    time, temp: degrees(hours.temperature_2m[start + i], fahrenheit), rain: hours.precipitation_probability[start + i],
  }));
}
