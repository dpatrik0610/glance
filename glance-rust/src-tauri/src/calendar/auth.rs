use super::Result;
use crate::{developer::developer_open, disk_scan::shell, protected::protect};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    time::timeout,
};
use url::Url;

#[derive(Deserialize, Serialize)]
struct Credentials {
    client_id: String,
    client_secret: String,
    #[serde(default)]
    refresh_token: String,
}
#[derive(Deserialize)]
struct Desktop {
    installed: Credentials,
}
#[derive(Deserialize)]
struct Token {
    access_token: String,
    expires_in: u64,
    refresh_token: Option<String>,
}

async fn exchange(http: &Client, c: &Credentials, fields: &[(&str, &str)]) -> Result<Token> {
    let form = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("client_id", &c.client_id)
        .append_pair("client_secret", &c.client_secret)
        .extend_pairs(fields.iter().copied())
        .finish();
    let response = http
        .post("https://oauth2.googleapis.com/token")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(form)
        .send()
        .await
        .map_err(|_| "Cannot reach Google sign-in. Check your connection.")?;
    if !response.status().is_success() {
        return Err("Google sign-in expired or was rejected. Reconnect Calendar.".into());
    }
    response
        .json()
        .await
        .map_err(|_| "Invalid Google sign-in response.".into())
}

pub(super) struct Access {
    pub token: String,
    pub expires: std::time::Instant,
}

impl Token {
    fn access(self) -> Access {
        Access {
            token: self.access_token,
            expires: std::time::Instant::now()
                + Duration::from_secs(self.expires_in.min(3600).saturating_sub(60)),
        }
    }
}

pub(super) async fn resume(http: &Client, path: &Path) -> Result<Access> {
    let bytes = fs::read(path).map_err(|_| "Cannot read Google sign-in.")?;
    let c: Credentials =
        serde_json::from_slice(&protect(&bytes, false)?).map_err(|_| "Reconnect Calendar.")?;
    Ok(exchange(
        http,
        &c,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", &c.refresh_token),
        ],
    )
    .await?
    .access())
}

fn random() -> Result<String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| "Windows cannot start secure sign-in.")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn callback(line: &str, state: &str) -> Option<String> {
    let path = line.strip_prefix("GET /?")?.split_once(' ')?.0;
    let params = url::form_urlencoded::parse(path.as_bytes());
    let get = |key: &str| {
        params
            .clone()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.into_owned())
    };
    if get("state")? != state {
        return None;
    }
    Some(get("code").unwrap_or_default())
}

async fn wait(listener: TcpListener, state: &str) -> Result<String> {
    loop {
        let (socket, _) = listener
            .accept()
            .await
            .map_err(|_| "Sign-in callback failed.")?;
        let mut reader = BufReader::new(socket.take(8192));
        let mut line = String::new();
        if !matches!(
            timeout(Duration::from_secs(3), reader.read_line(&mut line)).await,
            Ok(Ok(_))
        ) {
            continue;
        }
        let Some(code) = callback(&line, state) else {
            continue;
        };
        let _=reader.into_inner().into_inner().write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nCache-Control: no-store\r\nConnection: close\r\n\r\nReturn to Glance to check your sign-in. You can close this tab.").await;
        return if code.is_empty() {
            Err("Google access was declined.".into())
        } else {
            Ok(code)
        };
    }
}

pub(super) async fn connect(
    window: tauri::Window,
    http: &Client,
    path: &Path,
) -> Result<Option<Access>> {
    let picker = window.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || shell::pick_path(picker, false))
        .await
        .map_err(|_| "Cannot open file picker.")??;
    let Some(file) = selected else {
        return Ok(None);
    };
    let mut data = Vec::new();
    Read::take(
        fs::File::open(file).map_err(|_| "Cannot open client file.")?,
        65536,
    )
    .read_to_end(&mut data)
    .map_err(|_| "Cannot read client file.")?;
    let Desktop { installed: mut c } = serde_json::from_slice(&data)
        .map_err(|_| "Choose the Desktop app OAuth client JSON from Google Cloud.")?;
    if !c.client_id.ends_with(".apps.googleusercontent.com") || c.client_secret.is_empty() {
        return Err("Invalid Google OAuth client.".into());
    }
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| "Cannot open local sign-in port.")?;
    let redirect = format!(
        "http://{}/",
        listener.local_addr().map_err(|_| "No local address.")?
    );
    let state = random()?;
    let verifier = random()?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut url =
        Url::parse("https://accounts.google.com/o/oauth2/v2/auth").map_err(|e| e.to_string())?;
    const SCOPE: &str = concat!(
        "https://www.googleapis.com/auth/calendar.events ",
        "https://www.googleapis.com/auth/calendar.calendarlist.readonly"
    );
    url.query_pairs_mut().extend_pairs([
        ("client_id", c.client_id.as_str()),
        ("redirect_uri", &redirect),
        ("response_type", "code"),
        ("scope", SCOPE),
        ("access_type", "offline"),
        ("prompt", "consent"),
        ("state", &state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
    ]);
    developer_open(window, url.into())?;
    let code = timeout(Duration::from_secs(180), wait(listener, &state))
        .await
        .map_err(|_| "Sign-in timed out. Try again.")??;
    let mut token = exchange(
        http,
        &c,
        &[
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", &redirect),
            ("code_verifier", &verifier),
        ],
    )
    .await?;
    c.refresh_token = token
        .refresh_token
        .take()
        .ok_or("Google did not grant offline access.")?;
    let encrypted = protect(
        &serde_json::to_vec(&c).map_err(|_| "Cannot encode sign-in.")?,
        true,
    )?;
    let dir = path.parent().ok_or("Missing application directory.")?;
    fs::create_dir_all(dir).map_err(|_| "Cannot create application directory.")?;
    let mut tmp =
        tempfile::NamedTempFile::new_in(dir).map_err(|_| "Cannot create sign-in file.")?;
    tmp.write_all(&encrypted)
        .map_err(|_| "Cannot save sign-in.")?;
    tmp.persist(path).map_err(|_| "Cannot save sign-in.")?;
    Ok(Some(token.access()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_accept_matching_callback() {
        assert_eq!(
            callback("GET /?state=s&code=a%2Fb HTTP/1.1", "s").as_deref(),
            Some("a/b")
        );
        assert_eq!(callback("GET /?state=other&code=a HTTP/1.1", "s"), None);
        assert_eq!(callback("GET /?code=a HTTP/1.1", "s"), None);
    }
}
