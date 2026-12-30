import { expect, test } from "bun:test";
import { matchLyrics, parseLyrics } from "../src/music/lyrics";
import { clock, position, updatePlayers } from "../src/music/player";

const song = { title: "Test", artist: "Example", duration: 200, album: "First" };
const track = { ...song, kind: "track" as const, id: 1, source: "Spotify", cover: null };
const playback = { kind: "playback" as const, id: 1, playing: true, rate: 1.5, toggle: true,
  previous: false, next: true, seek: true, shuffle: false, repeat: null, volume: 0.6 };

test("playback anchors pause and resume, preserves metadata and clamps time", () => {
  let players = updatePlayers([], track, 0);
  players = updatePlayers(players, playback, 1000);
  players = updatePlayers(players, { kind: "timeline", id: 1, position: 15, duration: 20, updated: 0 }, 1000);
  expect(position(players[0], 3000)).toBe(18);
  players = updatePlayers(players, { ...playback, playing: false }, 3000);
  expect(position(players[0], 6000)).toBe(18);
  players = updatePlayers(players, playback, 6000);
  expect(position(players[0], 9000)).toBe(20);
  expect(players[0].title).toBe(song.title);
  expect(clock(3605.8)).toBe("1:00:05");
  players = updatePlayers(players, { ...track, id: 2 }, 9000);
  expect(updatePlayers(players, { kind: "sessions", ids: [2] }, 9000).map(p => p.id)).toEqual([2]);
});

test("LRC handles repeated timestamps, offsets, metadata and fractional seconds", () => {
  expect(parseLyrics("[ar:Example]\n[offset:+250]\n[01:01.25][00:00.100]A\n[00:04.5]B")).toEqual([
    { time: 0, text: "A" }, { time: 4.25, text: "B" }, { time: 61, text: "A" },
  ]);
});

test("lyrics match recording and prefer synchronized results", () => {
  const row = { trackName: "test", artistName: "Example", duration: 201, plainLyrics: "Sample" };
  expect(matchLyrics(song, [{ ...row, artistName: "Different" }, { ...row, duration: 230 }, null])).toBeNull();
  expect(matchLyrics(song, [row])?.plain).toBe("Sample");
  expect(matchLyrics(song, [row, { ...row, syncedLyrics: "[00:05]Sample" }])?.lines[0].time).toBe(5);
  expect(matchLyrics(song, [{ ...row, plainLyrics: null, instrumental: true }])?.instrumental).toBe(true);
});
