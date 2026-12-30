use crate::process_control::{image, open};
use windows::{
    Win32::{
        Media::Audio::*,
        System::Com::{CLSCTX_ALL, CoCreateInstance},
    },
    core::{Interface, Result},
};

pub fn source(app: &str) -> (String, String) {
    let lower = app.to_ascii_lowercase();
    let stem = lower
        .rsplit('\\')
        .next()
        .unwrap_or_default()
        .trim_end_matches(".exe");
    let name = match stem
        .split(['!', '_'])
        .next()
        .unwrap_or_default()
        .rsplit('.')
        .next()
        .unwrap_or_default()
    {
        "spotify" => "Spotify",
        "chrome" => "Chrome",
        "msedge" => "Edge",
        "brave" => "Brave",
        "opera" => "Opera",
        "vivaldi" => "Vivaldi",
        "firefox" | "308046b0af4a39cb" => "Firefox",
        "zunemusic" => "Media Player",
        "zunevideo" => "Movies & TV",
        "vlc" => "VLC",
        "applemusic" => "Apple Music",
        "tidal" => "TIDAL",
        "deezer" => "Deezer",
        _ if lower.contains("spotifyab.spotifymusic") => "Spotify",
        _ if lower.contains("firefox") => "Firefox",
        _ if lower.contains("chrome.") => "Chrome",
        _ if lower.contains("msedge.") => "Edge",
        _ => app
            .rsplit('\\')
            .next()
            .unwrap_or(app)
            .split(['!', '_'])
            .next()
            .unwrap_or(app)
            .trim_end_matches(".exe"),
    };
    let exe = if lower.ends_with(".exe") {
        stem.to_owned()
    } else {
        match name {
            "Edge" => "msedge".into(),
            "Media Player" => "microsoft.media.player".into(),
            "Movies & TV" => "video.ui".into(),
            "Apple Music" => "applemusic".into(),
            _ => name.to_ascii_lowercase(),
        }
    };
    (name.to_owned(), format!("{exe}.exe"))
}

pub fn volume(exe: &str, set: Option<f32>) -> Result<Option<f32>> {
    // SAFETY: All audio interfaces live on the initialized MTA worker. Slice lengths
    // are the channel counts reported by the same session.
    unsafe {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let device = devices.GetDefaultAudioEndpoint(eRender, eMultimedia)?;
        let manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None)?;
        let sessions = manager.GetSessionEnumerator()?;
        let mut buf = vec![0; 32768];
        let mut level = None;
        for i in 0..sessions.GetCount()? {
            let Ok(session) = sessions
                .GetSession(i)
                .and_then(|s| s.cast::<IAudioSessionControl2>())
            else {
                continue;
            };
            let Some(path) = session
                .GetProcessId()
                .ok()
                .and_then(|pid| open(pid, 0))
                .and_then(|h| image(&h, &mut buf))
            else {
                continue;
            };
            if path.rsplit('\\').next() != Some(exe) {
                continue;
            }
            let audio: IChannelAudioVolume = session.cast()?;
            let mut values = vec![set.unwrap_or_default(); audio.GetChannelCount()? as usize];
            if values.is_empty() {
                continue;
            }
            if let Some(value) = set {
                audio.SetAllVolumes(&values, std::ptr::null())?;
                level = Some(value);
            } else {
                audio.GetAllVolumes(&mut values)?;
                return Ok(values.into_iter().reduce(f32::max));
            }
        }
        Ok(level)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resolves_mixer_process() {
        assert_eq!(
            source("Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic").1,
            "microsoft.media.player.exe"
        );
        assert_eq!(
            source("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify").1,
            "spotify.exe"
        );
        assert_eq!(source("msedge.exe").0, "Edge");
        assert_eq!(source("308046B0AF4A39CB").1, "firefox.exe");
    }
}
