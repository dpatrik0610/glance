export type Action = "play" | "pause" | "next" | "previous" | "shuffle" | "repeat" | { seek: number } | { volume: number };
type Track = { id: number; source: string; title: string; artist: string; album: string; cover: string | null };
type Playback = {
  playing: boolean; rate: number; toggle: boolean; previous: boolean; next: boolean; seek: boolean;
  shuffle: boolean | null; repeat: number | null; volume: number | null;
};
type Timeline = { position: number; duration: number; updated: number };
export type Player = Track & Playback & Timeline;
export type Update =
  | { kind: "sessions"; ids: number[] }
  | ({ kind: "track" } & Track)
  | ({ kind: "playback"; id: number } & Playback)
  | ({ kind: "timeline"; id: number } & Timeline)
  | { kind: "error"; message: string };

export function position(p: Timeline & Pick<Playback, "playing" | "rate">, now = Date.now()) {
  const elapsed = p.playing ? Math.max(0, now - p.updated) / 1000 * p.rate : 0;
  return Math.max(0, Math.min(p.duration, p.position + elapsed));
}

export function clock(seconds: number) {
  const n = Math.floor(seconds);
  const pad = (v: number) => String(v).padStart(2, "0");
  const mins = Math.floor(n / 60);
  return (mins >= 60 ? Math.floor(mins / 60) + ":" + pad(mins % 60) : mins) + ":" + pad(n % 60);
}

export function updatePlayers(players: Player[], event: Update, now: number): Player[] {
  if (event.kind === "error") return players;
  if (event.kind === "sessions") return players.filter(p => event.ids.includes(p.id));
  const old = players.find(p => p.id === event.id);
  if (!old) {
    if (event.kind !== "track") return players;
    return [...players, { ...event, playing: false, rate: 1, toggle: false, previous: false, next: false,
      seek: false, shuffle: null, repeat: null, volume: null, duration: 0, position: 0, updated: now }];
  }
  const next = { ...old, ...event };
  if (event.kind === "playback") {
    next.position = position(old, now);
    next.updated = now;
  } else if (event.kind === "timeline" && event.updated < 946684800000) {
    next.updated = now;
  }
  return players.map(p => p === old ? next : p);
}
