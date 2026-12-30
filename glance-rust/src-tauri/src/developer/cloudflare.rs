use reqwest::Client;
use serde_json::{Value, json};
use std::{
    fs,
    ptr::{null, null_mut},
    time::Duration,
};
use tauri::Manager;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
    },
};

fn protect(data: &[u8], encrypt: bool) -> Result<Vec<u8>, String> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len().try_into().map_err(|_| "Invalid token size")?,
        pbData: data.as_ptr().cast_mut(),
    };
    let mut out = CRYPT_INTEGER_BLOB::default();
    // SAFETY: DPAPI borrows the input only for this call and allocates its output with LocalAlloc.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 || out.pbData.is_null() {
            return Err(
                "Windows could not access the Cloudflare token. Reconnect with a new token.".into(),
            );
        }
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData.cast());
        Ok(bytes)
    }
}

async fn request(
    http: &Client,
    token: &str,
    path: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    let mut data = response(http, token, path, body).await?;
    Ok(if path == "graphql" {
        data["data"]["viewer"]["accounts"][0].take()
    } else {
        data["result"].take()
    })
}

async fn response(
    http: &Client,
    token: &str,
    path: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    let url = format!("https://api.cloudflare.com/client/v4/{path}");
    let req = match body {
        Some(b) => http.post(url).json(&b),
        None => http.get(url),
    };
    let res = req
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let data = res
        .json::<Value>()
        .await
        .map_err(|_| format!("Invalid Cloudflare response ({status})"))?;
    if !status.is_success() || data["success"] == false || !data["errors"][0].is_null() {
        return Err(data["errors"][0]["message"]
            .as_str()
            .unwrap_or("Check the API token permissions.")
            .into());
    }
    Ok(data)
}

fn analytics(account: &str, action: &str) -> Result<Value, String> {
    let storage = action == "sizes";
    let field = if action == "errors" {
        "workersInvocationsAdaptive(limit:1000,filter:{datetime_geq:$from,datetime_leq:$to}){sum{requests errors} dimensions{scriptName}}"
    } else if storage {
        "r2StorageAdaptiveGroups(limit:1000,filter:{datetime_geq:$from,datetime_leq:$to},orderBy:[datetime_DESC]){max{payloadSize metadataSize} dimensions{bucketName}}"
    } else {
        "workersInvocationsAdaptive(limit:1000,filter:{datetime_geq:$from,datetime_leq:$to}){sum{requests errors} quantiles{cpuTimeP50} dimensions{scriptName datetimeHour}}"
    };
    let end = OffsetDateTime::now_utc();
    let start = end
        - if action == "errors" {
            time::Duration::minutes(5)
        } else {
            time::Duration::days(if storage { 7 } else { 1 })
        };
    let query = [
        "query($a:string!,$from:Time!,$to:Time!){viewer{accounts(filter:{accountTag:$a}){",
        field,
        "}}}",
    ]
    .concat();
    Ok(
        json!({"query":query,"variables":{"a":account,"from":start.format(&Rfc3339).map_err(|e|e.to_string())?,"to":end.format(&Rfc3339).map_err(|e|e.to_string())?}}),
    )
}

const D1: &str = "d1/database?per_page=100";
const KV: &str = "storage/kv/namespaces?per_page=100";
const R2: &str = "r2/buckets";
const PAGES: &str = "pages/projects";
const WORKERS: &str = "workers/scripts";
fn zones(id: &str) -> String {
    format!("zones?account.id={id}&per_page=50")
}

fn project_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

fn deployment_status(d: &Value, worker: bool) -> &str {
    let stage = &d["latest_stage"];
    if worker {
        "success"
    } else if stage["status"] == "success" && stage["name"] != "deploy" {
        "active"
    } else {
        stage["status"].as_str().unwrap_or("unknown")
    }
}

fn deployment(d: &Value, worker: bool) -> Value {
    let meta = &d["deployment_trigger"]["metadata"];
    let status = deployment_status(d, worker);
    json!({"date":d["created_on"],"status":status,"url":d["url"],
        "message":if worker{&d["annotations"]["workers/message"]}else{&meta["commit_message"]},
        "branch":if worker{&d["source"]}else{&meta["branch"]},"commit":meta["commit_hash"],"author":d["author_email"]})
}

fn rows(data: &Value) -> impl Iterator<Item = &Value> {
    data.as_array().into_iter().flatten()
}

mod alerts;
pub(crate) use alerts::{CloudAlerts, monitor_cloudflare};

fn client() -> Result<&'static Client, String> {
    static HTTP: std::sync::OnceLock<Result<Client, String>> = std::sync::OnceLock::new();
    HTTP.get_or_init(|| {
        Client::builder()
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| e.to_string())
    })
    .as_ref()
    .map_err(Clone::clone)
}

#[tauri::command]
pub(crate) async fn cloudflare(
    window: tauri::Window,
    action: String,
    account: Option<String>,
    name: Option<String>,
    token: Option<String>,
) -> Result<Value, String> {
    super::main_only(&window)?;
    let dir = window.path().app_data_dir().map_err(|e| e.to_string())?;
    let file = dir.join("cloudflare.dat");
    let old = window
        .path()
        .data_dir()
        .map_err(|e| e.to_string())?
        .join("Glance/cloudflare.dat");
    if action == "disconnect" {
        if file.exists() {
            fs::remove_file(file).map_err(|e| e.to_string())?;
        }
        return Ok(Value::Null);
    }
    if action == "account" && !file.exists() {
        return Ok(json!({"legacy":old.is_file()}));
    }
    let secret = if action == "connect" {
        token.ok_or("Enter an API token")?.trim().to_owned()
    } else {
        let blob = fs::read(if action == "import" { &old } else { &file })
            .map_err(|_| "Connect a Cloudflare account first.")?;
        String::from_utf8(protect(&blob, false)?).map_err(|_| "Invalid token")?
    };
    if secret.is_empty() || secret.len() > 1024 || !secret.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("Invalid API token.".into());
    }
    let http = client()?;
    if matches!(action.as_str(), "connect" | "import" | "account") {
        let accounts = request(http, &secret, "accounts", None).await?;
        let first = &accounts[0];
        let id = first["id"]
            .as_str()
            .ok_or("This token cannot see an account.")?;
        if action != "account" {
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            fs::write(file, protect(secret.as_bytes(), true)?).map_err(|e| e.to_string())?;
        }
        return Ok(json!({"id":id,"name":first["name"]}));
    }
    let id = account
        .filter(|s| s.len() == 32 && s.bytes().all(|c| c.is_ascii_hexdigit()))
        .ok_or("Invalid account")?;
    let name = name.unwrap_or_default();
    let path = match action.as_str() {
        "workers" => WORKERS,
        "domain" => "workers/subdomain",
        "pages" => PAGES,
        "zones" => {
            return request(http, &secret, &zones(&id), None).await;
        }
        "d1" => D1,
        "kv" => KV,
        "r2" => R2,
        "traffic" | "sizes" => {
            return request(http, &secret, "graphql", Some(analytics(&id, &action)?)).await;
        }
        "worker" if project_name(&name) => &format!("workers/scripts/{name}/deployments"),
        "enabled" if project_name(&name) => &format!("workers/scripts/{name}/subdomain"),
        "page" if project_name(&name) => &format!("pages/projects/{name}/deployments?per_page=20"),
        _ => return Err("Invalid Cloudflare request.".into()),
    };
    let data = request(http, &secret, &format!("accounts/{id}/{path}"), None).await?;
    Ok(match action.as_str() {
        "workers" => rows(&data)
            .map(|w| json!({"name": w["id"], "date": w["modified_on"]}))
            .collect(),
        "pages" => rows(&data)
            .map(|p| {
                let latest = &p["latest_deployment"];
                let domain = p["domains"][0].as_str().or(p["subdomain"].as_str());
                json!({
                    "name": p["name"],
                    "domain": domain,
                    "date": latest["created_on"],
                    "latest": latest.as_object().map(|_| deployment(latest, false))
                })
            })
            .collect(),
        "worker" => rows(&data["deployments"])
            .map(|d| deployment(d, true))
            .collect(),
        "page" => rows(&data).map(|d| deployment(d, false)).collect(),
        _ => data,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protected_token_round_trip() {
        let blob = protect(b"example", true).unwrap();
        assert_ne!(blob, b"example");
        assert_eq!(protect(&blob, false).unwrap(), b"example");
    }
    #[test]
    fn build_success_is_not_deployed() {
        let d = json!({"latest_stage":{"name":"build","status":"success"}});
        assert_eq!(deployment(&d, false)["status"], "active");
        assert!(!project_name("../settings"));
    }
}
