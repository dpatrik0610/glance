//! Time-synced lyrics from lrclib.net (free, no key).
use crate::media::Track;
use windows::Data::Json::{JsonArray, JsonObject};
use windows::Foundation::Uri;
use windows::Web::Http::HttpClient;
use windows::core::{HSTRING, Result, h};

#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub at: f64,
    pub text: String,
}

/// Seconds. Releases of one song share their timing even when the listed lengths differ a little.
/// Beyond this it is probably a live version or a remix, and the lines would drift.
const MAX_LENGTH_DIFF: f64 = 15.0;

pub fn fetch(t: &Track) -> Result<Vec<Line>> {
    let http = HttpClient::new()?;
    http.DefaultRequestHeaders()?
        .UserAgent()?
        .TryParseAdd(h!("Overtone/0.1"))?;
    let get = |path: &str, args: &[(&str, &str)]| -> Result<HSTRING> {
        let mut url = format!("https://lrclib.net/api/{path}?");
        for (k, v) in args {
            url += &format!("{k}={}&", Uri::EscapeComponent(&HSTRING::from(*v))?.to_string_lossy());
        }
        http.GetStringAsync(&Uri::CreateUri(&HSTRING::from(url))?)?.join()
    };

    let artist = t.artist.split(", ").next().unwrap_or_default();
    let exact = get(
        "get",
        &[
            ("artist_name", artist),
            ("track_name", &t.title),
            ("album_name", &t.album),
            ("duration", &t.duration.round().to_string()),
        ],
    );
    if let Ok(lines) = exact.and_then(|s| synced(&JsonObject::Parse(&s)?))
        && !lines.is_empty()
    {
        return Ok(lines);
    }

    let found = get(
        "search",
        &[("artist_name", artist), ("track_name", plain_title(&t.title))],
    )?;
    let mut best = (MAX_LENGTH_DIFF, Vec::new());
    let results = JsonArray::Parse(&found)?;
    for i in 0..results.Size()? {
        let song = results.GetObjectAt(i)?;
        let diff = (song.GetNamedNumber(h!("duration")).unwrap_or(0.0) - t.duration).abs();
        if diff < best.0
            && let Ok(lines) = synced(&song)
            && !lines.is_empty()
        {
            best = (diff, lines);
        }
    }
    Ok(best.1)
}

fn synced(song: &JsonObject) -> Result<Vec<Line>> {
    Ok(parse(&song.GetNamedString(h!("syncedLyrics"))?.to_string_lossy()))
}

/// "Song (feat. X) - 2011 Remaster" -> "Song"
fn plain_title(title: &str) -> &str {
    let end = [" - ", " (", " ["].iter().filter_map(|s| title.find(s)).min();
    &title[..end.filter(|&i| i > 0).unwrap_or(title.len())]
}

fn parse(lrc: &str) -> Vec<Line> {
    let mut lines = Vec::new();
    for raw in lrc.lines() {
        let mut rest = raw.trim();
        let mut times = Vec::new();
        while let Some((tag, tail)) = rest.strip_prefix('[').and_then(|r| r.split_once(']')) {
            let Some(at) = tag
                .split_once(':')
                .and_then(|(m, s)| Some(m.parse::<f64>().ok()? * 60.0 + s.parse::<f64>().ok()?))
            else {
                break;
            };
            times.push(at);
            rest = tail.trim_start();
        }
        let text = if rest.is_empty() { "♪" } else { rest };
        lines.extend(times.into_iter().map(|at| Line { at, text: text.into() }));
    }
    lines.sort_by(|a, b| a.at.total_cmp(&b.at));
    lines
}

#[test]
fn parses_lrc() {
    let got = parse("[ar:Someone]\n[00:12.50] Hello\n[01:02.00][00:05.00]Chorus\n[00:20.00]\njunk");
    let want = [(5.0, "Chorus"), (12.5, "Hello"), (20.0, "♪"), (62.0, "Chorus")];
    assert_eq!(got, want.map(|(at, t)| Line { at, text: t.into() }));
}

#[test]
fn strips_title_suffixes() {
    assert_eq!(plain_title("Get Lucky (feat. Pharrell) - Radio Edit"), "Get Lucky");
    assert_eq!(plain_title("(Sittin' On) The Dock"), "(Sittin' On) The Dock");
}
