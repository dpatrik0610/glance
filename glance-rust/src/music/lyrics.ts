export function parseLyrics(text: string) {
  const offset = Number(text.match(/^\s*\[offset:([+-]?\d+)\]/im)?.[1] ?? 0) / 1000;
  const lines: { time: number; text: string }[] = [];
  for (const row of text.split(/\r?\n/)) {
    const stamps = [...row.matchAll(/\[(\d{1,4}):([0-5]\d(?:\.\d{1,3})?)\]/g)];
    const last = stamps[stamps.length - 1];
    if (!last) continue;
    const words = row.slice((last.index ?? 0) + last[0].length).trim();
    for (const [, min, sec] of stamps) {
      lines.push({ time: Math.max(0, Number(min) * 60 + Number(sec) - offset), text: words });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

type Song = { title: string; artist: string; album: string; duration: number };
export type Lyrics = { plain: string; lines: ReturnType<typeof parseLyrics>; instrumental: boolean };

export function matchLyrics(song: Song, data: unknown): Lyrics | null {
  if (!Array.isArray(data)) throw new Error("Invalid lyrics response");
  const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const artist = normalize(song.artist);
  let best: Lyrics | null = null;
  let score = -Infinity;
  for (const row of data) {
    if (typeof row?.trackName !== "string" || normalize(row.trackName) !== normalize(song.title)
      || typeof row.artistName !== "string" || typeof row.duration !== "number") continue;
    const candidate = normalize(row.artistName);
    if (artist !== candidate && !artist.split(/, |; /).includes(candidate) && !candidate.split(/, |; /).includes(artist)) continue;
    const delta = song.duration ? Math.abs(row.duration - song.duration) : 0;
    if (delta > 5) continue;
    const plain = typeof row.plainLyrics === "string" ? row.plainLyrics.trim() : "";
    const lines = typeof row.syncedLyrics === "string" ? parseLyrics(row.syncedLyrics) : [];
    const instrumental = row.instrumental === true;
    if (!plain && !lines.length && !instrumental) continue;
    const sameAlbum = song.album && typeof row.albumName === "string" && normalize(row.albumName) === normalize(song.album);
    const rank = (lines.length ? 6 : 0) + (sameAlbum ? 2 : 0) + (artist === candidate ? 2 : 0) - delta;
    if (rank > score) {
      best = { plain, lines, instrumental };
      score = rank;
    }
  }
  return best;
}

export async function lookup(song: Song, signal: AbortSignal) {
  const params = new URLSearchParams({ track_name: song.title, artist_name: song.artist });
  const result = await fetch("https://lrclib.net/api/search?" + params, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]), credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
  });
  if (!result.ok) throw new Error("Lyrics unavailable");
  return matchLyrics(song, await result.json());
}
