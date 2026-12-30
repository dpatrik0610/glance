use super::{Result, error};
use std::{
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::ipc::Channel;
use windows::{
    Foundation::TimeSpan,
    Media::{
        MediaProperties::{
            AudioEncodingProperties, AudioEncodingQuality as Audio,
            MediaEncodingProfile as Profile, VideoEncodingQuality as Video,
        },
        Transcoding::{MediaTranscoder, TranscodeFailureReason},
    },
    Storage::StorageFile,
    Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize},
    core::HSTRING,
};
use windows_future::AsyncActionProgressHandler;

type Work<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(serde::Deserialize)]
pub struct Options {
    format: String,
    quality: String,
    height: u32,
    start: f64,
    end: Option<f64>,
}

#[derive(serde::Serialize)]
pub struct Info {
    duration: f64,
    video: bool,
    audio: bool,
    width: u32,
    height: u32,
    bitrate: Option<u64>,
}

fn pcm_rate(audio: &AudioEncodingProperties) -> Work<u32> {
    Ok(audio
        .SampleRate()?
        .saturating_mul(audio.ChannelCount()?)
        .saturating_mul(audio.BitsPerSample()?))
}

impl Options {
    pub fn extension(&self) -> Result<&str> {
        Ok(match self.format.as_str() {
            "hevc" => "mp4",
            "mp4" | "wmv" | "mp3" | "m4a" | "wma" | "flac" | "wav" => self.format.as_str(),
            _ => return Err("Unknown media format.".into()),
        })
    }

    fn profile(&self, source: &Profile) -> Work<Profile> {
        let (quality, bpp) = match self.quality.as_str() {
            "high" => (Audio::High, 0.1),
            "medium" => (Audio::Medium, 0.06),
            "low" => (Audio::Low, 0.035),
            _ => return Err("Invalid quality.".into()),
        };
        let preset = Video::HD1080p;
        let output = match self.format.as_str() {
            "mp4" => Profile::CreateMp4(preset),
            "hevc" => Profile::CreateHevc(preset),
            "wmv" => Profile::CreateWmv(preset),
            "mp3" => Profile::CreateMp3(quality),
            "m4a" => Profile::CreateM4a(quality),
            "wma" => Profile::CreateWma(quality),
            "wav" => Profile::CreateWav(Audio::High),
            "flac" => Profile::CreateFlac(Audio::High),
            _ => return Err("Unknown media format.".into()),
        }?;
        if let Ok(video) = output.Video() {
            let input = source
                .Video()
                .map_err(|_| "Choose an audio format for this file.")?;
            let height = input.Height()?;
            if height < 2 {
                return Err("Invalid video height.".into());
            }
            let h = if self.height == 0 {
                height
            } else {
                self.height.min(height)
            } & !1;
            let w =
                (f64::from(input.Width()?) * f64::from(h) / f64::from(height)).round() as u32 & !1;
            video.SetWidth(w)?;
            video.SetHeight(h)?;
            let rate = input.FrameRate()?;
            let (n, d) = (rate.Numerator()?, rate.Denominator()?);
            let fps = if n > 0 && d > 0 {
                video.FrameRate()?.SetNumerator(n)?;
                video.FrameRate()?.SetDenominator(d)?;
                f64::from(n) / f64::from(d)
            } else {
                30.
            };
            let factor = if self.format == "hevc" { 0.5 } else { 1. };
            video.SetBitrate(
                (f64::from(w) * f64::from(h) * fps * bpp * factor).max(64000.) as u32,
            )?;
            if source.Audio().is_err() {
                output.SetAudio(None)?;
            }
        } else {
            let input = source
                .Audio()
                .map_err(|_| "This video has no audio track.")?;
            if matches!(self.format.as_str(), "wav" | "flac") {
                let audio = output.Audio()?;
                if input.SampleRate()? > 0 {
                    audio.SetSampleRate(input.SampleRate()?)?;
                }
                if input.ChannelCount()? > 0 {
                    audio.SetChannelCount(input.ChannelCount()?)?;
                }
                if matches!(input.BitsPerSample()?, 16 | 24) {
                    audio.SetBitsPerSample(input.BitsPerSample()?)?;
                }
                if self.format == "wav" {
                    audio.SetBitrate(pcm_rate(&audio)?)?;
                }
            }
        }
        Ok(output)
    }
}

fn file(path: &Path) -> Work<StorageFile> {
    Ok(StorageFile::GetFileFromPathAsync(&HSTRING::from(path.as_os_str()))?.join()?)
}

// Windows rounds FLAC durations down to whole seconds. STREAMINFO gives the exact sample count.
fn flac_duration(path: &Path) -> Option<f64> {
    use std::io::Read;
    if !path.extension()?.eq_ignore_ascii_case("flac") {
        return None;
    }
    let mut header = [0u8; 26];
    std::fs::File::open(path)
        .ok()?
        .read_exact(&mut header)
        .ok()?;
    if &header[..4] != b"fLaC" || header[4] & 0x7f != 0 {
        return None;
    }
    let stream = u64::from_be_bytes(header[18..26].try_into().ok()?);
    let rate = stream >> 44;
    let samples = stream & ((1 << 36) - 1);
    (rate > 0 && samples > 0).then_some(samples as f64 / rate as f64)
}

fn with_input<T>(
    path: &Path,
    work: impl FnOnce(StorageFile, Profile, f64) -> Work<T>,
) -> Result<T> {
    // All WinRT objects are created and released on this worker.
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED)
            .ok()
            .map_err(error)?;
    }
    let result = (|| {
        let input = file(path)?;
        let profile = Profile::CreateFromFileAsync(&input)?.join()?;
        let duration = match flac_duration(path) {
            Some(duration) => duration,
            None => {
                input
                    .Properties()?
                    .GetMusicPropertiesAsync()?
                    .join()?
                    .Duration()?
                    .Duration as f64
                    / 1e7
            }
        };
        work(input, profile, duration)
    })();
    unsafe {
        CoUninitialize();
    }
    result.map_err(error)
}

pub fn probe(path: &Path, options: &Options) -> Result<Info> {
    with_input(path, |_, source, duration| {
        let (video, audio) = (source.Video().is_ok(), source.Audio().is_ok());
        if !video && !audio {
            return Err("No supported video or audio stream.".into());
        }
        let mut info = Info {
            duration,
            video,
            audio,
            width: 0,
            height: 0,
            bitrate: None,
        };
        if let Ok(profile) = options.profile(&source) {
            let mut rate = 0;
            if let Ok(v) = profile.Video() {
                info.width = v.Width()?;
                info.height = v.Height()?;
                rate += u64::from(v.Bitrate()?);
            }
            if let Ok(a) = profile.Audio() {
                rate += if options.format == "flac" {
                    // FLAC has no target bitrate. Assume 60% of PCM size for typical music.
                    u64::from(pcm_rate(&a)?) * 3 / 5
                } else {
                    u64::from(a.Bitrate()?)
                };
            }
            if rate > 0 {
                info.bitrate = Some(rate);
            }
        }
        Ok(info)
    })
}

pub fn convert(
    path: &Path,
    dest: &Path,
    options: &Options,
    progress: Channel<f64>,
    cancel: Arc<AtomicBool>,
) -> Result<()> {
    with_input(path, |input, source, duration| {
        let end = options.end.unwrap_or(duration);
        if options.start < 0. || end <= options.start || end > duration + 0.001 {
            return Err("Choose a valid trim range.".into());
        }
        let profile = options.profile(&source)?;
        let encoder = MediaTranscoder::new()?;
        encoder.SetAlwaysReencode(true)?;
        let time = |seconds: f64| TimeSpan {
            Duration: (seconds * 1e7).round() as i64,
        };
        encoder.SetTrimStartTime(time(options.start))?;
        if end < duration {
            encoder.SetTrimStopTime(time(end))?;
        }
        let output = file(dest)?;
        let prepared = encoder
            .PrepareFileTranscodeAsync(&input, &output, &profile)?
            .join()?;
        if !prepared.CanTranscode()? {
            return Err(match prepared.FailureReason()? {
                TranscodeFailureReason::CodecNotFound => {
                    "Windows is missing a codec. For HEVC, install HEVC Video Extensions."
                }
                _ => "Windows cannot convert this file with the selected settings.",
            }
            .into());
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("Cancelled.".into());
        }
        let action = prepared.TranscodeAsync()?;
        action.SetProgress(&AsyncActionProgressHandler::<f64>::new(
            move |action, value| {
                if cancel.load(Ordering::Relaxed) {
                    action.ok()?.Cancel()?;
                } else {
                    let _ = progress.send(*value);
                }
                Ok(())
            },
        ))?;
        action.join()?;
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_fractional_flac_duration() {
        let file = tempfile::Builder::new().suffix(".flac").tempfile().unwrap();
        let mut header = [0u8; 26];
        header[..4].copy_from_slice(b"fLaC");
        header[18..].copy_from_slice(&((44100u64 << 44) | 66150).to_be_bytes());
        std::fs::write(file.path(), header).unwrap();
        assert_eq!(flac_duration(file.path()), Some(1.5));
    }

    #[test]
    fn trims_silent_wave_using_windows() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("silence.wav");
        let dest = dir.path().join("short.wav");
        let mut wav = b"RIFF".to_vec();
        wav.extend(88236u32.to_le_bytes());
        wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
        wav.extend(44100u32.to_le_bytes());
        wav.extend(88200u32.to_le_bytes());
        wav.extend(b"\x02\0\x10\0data");
        wav.extend(88200u32.to_le_bytes());
        wav.resize(88244, 0);
        std::fs::write(&path, wav).unwrap();
        std::fs::write(&dest, []).unwrap();
        let options = Options {
            format: "wav".into(),
            quality: "high".into(),
            height: 0,
            start: 0.2,
            end: Some(0.7),
        };
        convert(
            &path,
            &dest,
            &options,
            Channel::new(|_| Ok(())),
            Arc::default(),
        )
        .unwrap();
        let info = probe(&dest, &options).unwrap();
        assert_eq!(info.bitrate, Some(705600));
        let flac = Options {
            format: "flac".into(),
            ..options
        };
        assert_eq!(probe(&path, &flac).unwrap().bitrate, Some(423360));
        assert!(
            (info.duration - 0.5).abs() < 0.05,
            "duration {}",
            info.duration
        );
    }
}
