use super::{
    D1, KV, PAGES, R2, WORKERS, analytics, client, deployment_status, protect, request, response,
    zones,
};
use crate::{system::notifications::cloud_alerts, timers::notify};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, fs, path::Path, time::Duration};
use tauri::{AppHandle, Manager};

#[derive(Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct CloudAlerts {
    deployments: bool,
    domains: bool,
    errors: bool,
    storage: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Source {
    Pages,
    Workers,
    Errors,
    Domains,
    Database,
    Namespace,
    Bucket,
}

use Source::*;

type Snapshot = HashMap<String, String>;

impl Source {
    fn target(self) -> &'static str {
        match self {
            Domains => "cloudflare-zones",
            Database | Namespace | Bucket => "cloudflare-storage",
            _ => "cloudflare",
        }
    }

    async fn fetch(
        self,
        token: &str,
        id: &str,
        previous: Option<&Snapshot>,
    ) -> Result<Snapshot, String> {
        let path = match self {
            Pages => PAGES,
            Workers => WORKERS,
            Database => D1,
            Namespace => KV,
            Bucket => R2,
            Domains => &zones(id),
            Errors => {
                let data =
                    request(client()?, token, "graphql", Some(analytics(id, "errors")?)).await?;
                return self
                    .snapshot(&data["workersInvocationsAdaptive"], previous)
                    .ok_or_else(|| "Missing Worker analytics".into());
            }
        };
        let base = if self == Domains {
            path.to_owned()
        } else {
            format!("accounts/{id}/{path}")
        };
        let mut next = Snapshot::new();
        let mut url = base.clone();
        let mut page = 1;
        loop {
            let data = response(client()?, token, &url, None).await?;
            let result = &data["result"];
            let rows = if self == Bucket {
                &result["buckets"]
            } else {
                result
            };
            next.extend(self.snapshot(rows, previous).ok_or("Invalid inventory")?);
            let info = &data["result_info"];
            if result["truncated"] == true
                || info["cursor"].as_str().is_some_and(|s| !s.is_empty())
                || info["cursors"]["after"]
                    .as_str()
                    .is_some_and(|s| !s.is_empty())
            {
                return Err("Partial inventory".into());
            }
            if page >= info["total_pages"].as_u64().unwrap_or(1) {
                return Ok(next);
            }
            if page >= 10 || info["page"].as_u64() != Some(page) {
                return Err("Incomplete inventory".into());
            }
            page += 1;
            let separator = if base.contains('?') { '&' } else { '?' };
            url = format!("{base}{separator}page={page}");
        }
    }

    fn snapshot(self, data: &Value, previous: Option<&Snapshot>) -> Option<Snapshot> {
        let mut next = Snapshot::new();
        for row in data.as_array()? {
            let name = match self {
                Workers => &row["id"],
                Errors => &row["dimensions"]["scriptName"],
                Namespace => &row["title"],
                _ => &row["name"],
            }
            .as_str()?;
            let value = match self {
                Pages => {
                    let d = &row["latest_deployment"];
                    let status = deployment_status(d, false);
                    if !matches!(status, "success" | "failure") {
                        continue;
                    }
                    format!("{}:{status}", d["id"].as_str()?)
                }
                Workers => row["modified_on"].as_str()?.to_owned(),
                Domains => row["status"].as_str()?.to_owned(),
                Errors => {
                    let requests = row["sum"]["requests"].as_f64()?;
                    let errors = row["sum"]["errors"].as_f64()?;
                    let active = previous.is_some_and(|p| p.contains_key(name));
                    let rate = 100. * errors / requests.max(1.);
                    if requests < 20. || rate < if active { 3. } else { 5. } {
                        continue;
                    }
                    format!("{rate:.1}% errors")
                }
                _ => String::new(),
            };
            next.insert(name.to_owned(), value);
        }
        Some(next)
    }

    fn changes(self, previous: Option<&Snapshot>, next: &Snapshot) -> Vec<(String, String)> {
        let mut events = Vec::new();
        if previous.is_none() && self != Errors {
            return events;
        }
        for (name, value) in next {
            let old = previous.and_then(|p| p.get(name));
            if old == Some(value) {
                continue;
            }
            let message = match self {
                Pages if value.ends_with(":failure") => "Deploy failed".into(),
                Pages => "Deployed".into(),
                Workers => "Worker updated".into(),
                Errors if old.is_some() => continue,
                Errors => value.clone(),
                Domains => match old {
                    Some(status) => format!("{status} → {value}"),
                    None => format!("Added · {value}"),
                },
                Database => "D1 added".into(),
                Namespace => "KV added".into(),
                Bucket => "R2 added".into(),
            };
            events.push((name.clone(), message));
        }
        let removed = match self {
            Domains => "Domain removed",
            Database => "D1 removed",
            Namespace => "KV removed",
            Bucket => "R2 removed",
            _ => return events,
        };
        if let Some(old) = previous {
            for name in old.keys().filter(|n| !next.contains_key(*n)) {
                events.push((name.clone(), removed.into()));
            }
        }
        events
    }
}

#[derive(Default)]
struct Monitor {
    encrypted: Vec<u8>,
    account: String,
    snapshots: HashMap<Source, Snapshot>,
    storage_ticks: u8,
}

impl Monitor {
    async fn poll(&mut self, app: &AppHandle, file: &Path) -> Result<(), String> {
        let prefs = cloud_alerts(app);
        if prefs == CloudAlerts::default() || !file.is_file() {
            *self = Self::default();
            return Ok(());
        }
        let blob = fs::read(file).map_err(|e| e.to_string())?;
        let token = String::from_utf8(protect(&blob, false)?).map_err(|_| "Invalid token")?;
        if blob != self.encrypted {
            let accounts = request(client()?, &token, "accounts", None).await?;
            let account = accounts[0]["id"]
                .as_str()
                .filter(|s| s.len() == 32 && s.bytes().all(|c| c.is_ascii_hexdigit()))
                .ok_or("Invalid account")?;
            *self = Self {
                encrypted: blob,
                account: account.to_owned(),
                ..Self::default()
            };
        }
        for (source, enabled) in [
            (Pages, prefs.deployments),
            (Workers, prefs.deployments),
            (Errors, prefs.errors),
            (Domains, prefs.domains),
            (Database, prefs.storage),
            (Namespace, prefs.storage),
            (Bucket, prefs.storage),
        ] {
            if !enabled {
                self.snapshots.remove(&source);
                continue;
            }
            if matches!(source, Database | Namespace | Bucket) && self.storage_ticks != 0 {
                continue;
            }
            let previous = self.snapshots.get(&source);
            let result = source.fetch(&token, &self.account, previous).await;
            if cloud_alerts(app) != prefs || fs::read(file).as_deref().ok() != Some(&self.encrypted)
            {
                return Ok(());
            }
            let Ok(next) = result else { continue };
            let events = source.changes(previous, &next);
            if events.len() > 3 {
                notify(
                    app,
                    "Cloudflare".into(),
                    format!("{} changes", events.len()),
                    "View".into(),
                    source.target(),
                );
            } else {
                for (name, message) in events {
                    notify(app, name, message, "Cloudflare".into(), source.target());
                }
            }
            self.snapshots.insert(source, next);
        }
        self.storage_ticks = if prefs.storage {
            (self.storage_ticks + 1) % 5
        } else {
            0
        };
        Ok(())
    }
}

pub(crate) fn monitor_cloudflare(app: AppHandle) {
    let Ok(dir) = app.path().app_data_dir() else {
        return;
    };
    let file = dir.join("cloudflare.dat");
    tauri::async_runtime::spawn(async move {
        let mut monitor = Monitor::default();
        tokio::time::sleep(Duration::from_secs(5)).await;
        let mut ticks = tokio::time::interval(Duration::from_secs(60));
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            ticks.tick().await;
            let _ = monitor.poll(&app, &file).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_finished_deployments_fire_once() {
        let snapshot = |stage: &str, status: &str| {
            Pages.snapshot(&json!([{"name":"web","latest_deployment":{"id":"a","latest_stage":{"name":stage,"status":status}}}]),None).unwrap()
        };
        let build = snapshot("build", "success");
        assert!(build.is_empty());
        for status in ["success", "failure"] {
            let done = snapshot("deploy", status);
            assert!(Pages.changes(None, &done).is_empty());
            assert_eq!(Pages.changes(Some(&build), &done).len(), 1);
            assert!(Pages.changes(Some(&done), &done).is_empty());
        }
    }

    #[test]
    fn inventories_need_a_valid_baseline() {
        for source in [Database, Namespace, Bucket, Domains] {
            let items = source
                .snapshot(
                    &json!([{"name":"store","title":"store","status":"pending"}]),
                    None,
                )
                .unwrap();
            assert!(source.changes(None, &items).is_empty());
            assert!(source.snapshot(&Value::Null, Some(&items)).is_none());
            assert_eq!(source.changes(Some(&items), &Snapshot::new()).len(), 1);
            assert_eq!(source.changes(Some(&Snapshot::new()), &items).len(), 1);
            if source == Domains {
                let active = source
                    .snapshot(&json!([{"name":"store","status":"active"}]), None)
                    .unwrap();
                assert_eq!(
                    source.changes(Some(&items), &active)[0].1,
                    "pending → active"
                );
            }
        }
    }

    #[test]
    fn errors_ignore_low_volume_and_rearm_after_recovery() {
        let sample = |requests: u32, errors: u32, prev: Option<&Snapshot>| {
            Errors.snapshot(&json!([{"dimensions":{"scriptName":"api"},"sum":{"requests":requests,"errors":errors}}]),prev).unwrap()
        };
        assert!(sample(19, 5, None).is_empty());
        let high = sample(100, 5, None);
        assert_eq!(Errors.changes(None, &high).len(), 1);
        let elevated = sample(100, 4, Some(&high));
        assert!(!elevated.is_empty());
        assert!(Errors.changes(Some(&high), &elevated).is_empty());
        let recovered = sample(100, 2, Some(&elevated));
        assert_eq!(Errors.changes(Some(&recovered), &high).len(), 1);
    }
}
