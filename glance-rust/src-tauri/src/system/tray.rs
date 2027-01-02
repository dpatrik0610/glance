use super::{IslandCounters, read_temperatures};
use std::time::Duration;
use tauri::tray::TrayIcon;
use tokio::sync::watch;

pub(crate) async fn update(
    tray: TrayIcon,
    title: &'static str,
    mut hovered: watch::Receiver<bool>,
) {
    while hovered.wait_for(|active| *active).await.is_ok() {
        let mut counters = IslandCounters::default();
        let mut first = true;
        loop {
            let Ok((next, text)) = tauri::async_runtime::spawn_blocking(move || {
                if first {
                    counters.sample(true, false);
                    read_temperatures();
                    std::thread::sleep(Duration::from_millis(250));
                }
                let stats = counters.sample(true, false);
                let temps = read_temperatures();
                let cpu = reading(stats.cpu, temps.cpu_celsius);
                let gpu = reading(stats.gpu, temps.gpu_celsius);
                (counters, format!("{title}\nCPU  {cpu}\nGPU  {gpu}"))
            })
            .await
            else {
                return;
            };
            if !*hovered.borrow() {
                break;
            }
            let _ = tray.set_tooltip(Some(text));
            counters = next;
            first = false;
            if tokio::time::timeout(Duration::from_secs(2), hovered.changed())
                .await
                .is_ok()
            {
                break;
            }
        }
        let _ = tray.set_tooltip(Some(title));
    }
}

fn reading(usage: Option<f64>, temperature: Option<f64>) -> String {
    let value =
        |n: Option<f64>, unit: &str| n.map_or_else(|| "—".to_owned(), |v| format!("{v:.0}{unit}"));
    format!("{} · {}", value(usage, "%"), value(temperature, " °C"))
}

#[test]
fn formats_load_and_temperature_independently() {
    assert_eq!(reading(Some(23.7), Some(51.2)), "24% · 51 °C");
    assert_eq!(reading(Some(0.0), None), "0% · —");
    assert_eq!(reading(None, Some(40.0)), "— · 40 °C");
}
