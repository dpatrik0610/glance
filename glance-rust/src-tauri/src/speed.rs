use std::{
    net::IpAddr,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    time::Duration,
};

use reqwest::{Body, Client, StatusCode, header, redirect};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio::{
    sync::Mutex,
    task::JoinSet,
    time::{Instant, sleep, timeout_at},
};

#[derive(Deserialize)]
struct IpInfo {
    ip: IpAddr,
    city: Option<String>,
    country: Option<String>,
    org: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct PublicIp {
    ip: IpAddr,
    r#where: String,
}

impl From<IpInfo> for PublicIp {
    fn from(info: IpInfo) -> Self {
        let org = info.org.as_deref().unwrap_or("").trim();
        let provider = match org.split_once(char::is_whitespace) {
            Some((asn, name))
                if asn
                    .strip_prefix("AS")
                    .is_some_and(|s| s.parse::<u32>().is_ok()) =>
            {
                name.trim()
            }
            _ => org,
        };
        let place = [info.city, info.country]
            .into_iter()
            .flatten()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        let r#where = [provider, &place]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" · ");
        Self {
            ip: info.ip,
            r#where,
        }
    }
}

fn client() -> Result<Client, String> {
    Client::builder()
        .https_only(true)
        .redirect(redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn network_public_ip() -> Result<PublicIp, String> {
    let mut response = client()?
        .get("https://ipinfo.io/json")
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| e.to_string())?;
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if body.len() + chunk.len() > 16 * 1024 {
            return Err("Unexpected response from ipinfo.io.".into());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice::<IpInfo>(&body)
        .map(Into::into)
        .map_err(|e| e.to_string())
}

struct Server {
    name: &'static str,
    down: &'static str,
    up: &'static str,
}

const SERVERS: [Server; 2] = [
    Server {
        name: "Cloudflare",
        down: "https://speed.cloudflare.com/__down?bytes=50000000",
        up: "https://speed.cloudflare.com/__up",
    },
    Server {
        name: "CESNET Prague",
        down: "https://speedtest.cesnet.cz/backend/garbage.php?ckSize=100",
        up: "https://speedtest.cesnet.cz/backend/empty.php",
    },
];

#[derive(Clone, Default, Serialize)]
pub(crate) struct Speed {
    stage: &'static str,
    server: &'static str,
    note: String,
    ping: Option<u32>,
    jitter: Option<f64>,
    down: Option<f64>,
    up: Option<f64>,
    live: f64,
    downs: Vec<f64>,
    ups: Vec<f64>,
}

impl Speed {
    fn latency(&mut self, times: &mut [u32]) {
        if times.is_empty() {
            return;
        }
        self.jitter = Some(
            times
                .windows(2)
                .map(|p| f64::from(p[0].abs_diff(p[1])))
                .sum::<f64>()
                / (times.len() - 1).max(1) as f64,
        );
        times.sort_unstable();
        self.ping = Some(times[times.len() / 2]);
    }

    fn send(&self, progress: &Channel<Speed>) -> Result<(), String> {
        progress.send(self.clone()).map_err(|e| e.to_string())
    }
}

async fn transfer(
    client: Client,
    server: &Server,
    upload: bool,
    bytes: Arc<AtomicU64>,
) -> Result<(), String> {
    const CHUNK: &[u8] = &[0; 64 * 1024];
    const CHUNKS: usize = 128;
    loop {
        let request = if upload {
            let count = bytes.clone();
            let body = futures_util::stream::iter((0..CHUNKS).map(move |_| {
                count.fetch_add(CHUNK.len() as u64, Relaxed);
                Ok::<_, std::io::Error>(CHUNK)
            }));
            client
                .post(server.up)
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .header(header::CONTENT_LENGTH, CHUNK.len() * CHUNKS)
                .body(Body::wrap_stream(body))
        } else {
            client.get(server.down)
        };
        let mut response = request.send().await.map_err(|e| e.to_string())?;
        if response.status() == StatusCode::TOO_MANY_REQUESTS {
            return Err(format!(
                "{} rate limit. Try again in a few minutes.",
                server.name
            ));
        }
        if !response.status().is_success() {
            return Err(format!("{} returned {}.", server.name, response.status()));
        }
        while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
            if !upload {
                bytes.fetch_add(chunk.len() as u64, Relaxed);
            }
        }
    }
}

async fn measure(
    client: &Client,
    server: &'static Server,
    upload: bool,
    mut report: impl FnMut(f64) -> Result<(), String>,
) -> Result<f64, String> {
    let bytes = Arc::new(AtomicU64::new(0));
    let mut workers = JoinSet::new();
    for _ in 0..4 {
        workers.spawn(transfer(client.clone(), server, upload, bytes.clone()));
    }
    // Exclude the first second of TCP ramp-up from both byte and time totals.
    sleep(Duration::from_secs(1)).await;
    let start = Instant::now();
    let baseline = bytes.load(Relaxed);
    let end = start + Duration::from_secs(6);
    loop {
        let tick = (Instant::now() + Duration::from_millis(250)).min(end);
        if let Ok(Some(worker)) = timeout_at(tick, workers.join_next()).await {
            worker.map_err(|e| e.to_string())??;
        }
        let rate = (bytes.load(Relaxed) - baseline) as f64 * 8e-6 / start.elapsed().as_secs_f64();
        report(rate)?;
        if Instant::now() >= end {
            if rate == 0.0 {
                return Err(format!("{} did not transfer data.", server.name));
            }
            return Ok(rate);
        }
    }
}

async fn run(result: &mut Speed, progress: &Channel<Speed>) -> Result<(), String> {
    let mut times = Vec::with_capacity(8);
    result.send(progress)?;
    for _ in 0..8 {
        if let Some(ms) = tokio::task::spawn_blocking(crate::system::network::internet_ping)
            .await
            .map_err(|e| e.to_string())?
        {
            times.push(ms);
            result.live = f64::from(ms);
            result.send(progress)?;
        }
        sleep(Duration::from_millis(150)).await;
    }
    result.latency(&mut times);
    let client = client()?;
    let mut server = &SERVERS[0];
    let mut fallbacks = SERVERS[1..].iter();
    for upload in [false, true] {
        loop {
            result.stage = if upload { "up" } else { "down" };
            result.server = server.name;
            result.note = format!(
                "Testing {} · {}…",
                if upload { "upload" } else { "download" },
                server.name
            );
            result.live = 0.0;
            if upload {
                result.ups.clear();
            } else {
                result.downs.clear();
            }
            result.send(progress)?;
            let measured = measure(&client, server, upload, |value| {
                result.live = value;
                if upload {
                    result.ups.push(value);
                } else {
                    result.downs.push(value);
                }
                result.send(progress)
            })
            .await;
            match measured {
                Ok(rate) => {
                    if upload {
                        result.up = Some(rate);
                    } else {
                        result.down = Some(rate);
                    }
                    break;
                }
                Err(error) => server = fallbacks.next().ok_or(error)?,
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn network_speed_start(progress: Channel<Speed>) -> Result<(), String> {
    static RUNNING: Mutex<()> = Mutex::const_new(());
    let _guard = RUNNING
        .try_lock()
        .map_err(|_| "A speed test is already running.")?;
    let mut result = Speed {
        stage: "ping",
        server: SERVERS[0].name,
        note: "Measuring latency…".into(),
        ..Speed::default()
    };
    match run(&mut result, &progress).await {
        Ok(()) => {
            result.stage = "done";
            result.note = result.server.into();
        }
        Err(message) => {
            result.stage = "failed";
            result.note = format!("Test failed: {message}");
        }
    }
    result.live = 0.0;
    result.send(&progress)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_ip_requires_an_address_and_trims_the_provider_number() {
        let info: IpInfo = serde_json::from_str(
            r#"{"ip":"2001:db8::1","org":"AS123 ISP","city":"Budapest","country":"HU"}"#,
        )
        .unwrap();
        let shown = serde_json::to_value(PublicIp::from(info)).unwrap();
        assert_eq!(shown["where"], "ISP · Budapest, HU");
        assert!(serde_json::from_str::<IpInfo>(r#"{"ip":"invalid"}"#).is_err());
    }

    #[test]
    fn latency_uses_the_upper_median_and_jitter_in_capture_order() {
        let mut result = Speed::default();
        result.latency(&mut []);
        assert_eq!(result.ping, None);
        result.latency(&mut [3, 10, 4, 6]);
        assert_eq!(result.ping, Some(6));
        assert_eq!(result.jitter, Some(5.0));
    }
}
