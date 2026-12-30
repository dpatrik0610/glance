mod auth;
use reqwest::{Client, StatusCode, Url};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{fs, time::Duration};
use tauri::Manager;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use tokio::sync::Mutex;

type Result<T> = std::result::Result<T, String>;
const API: &str = "https://www.googleapis.com/calendar/v3/";
static SIGN_IN: Mutex<Option<auth::Access>> = Mutex::const_new(None);

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Action {
    Status,
    Connect,
    Disconnect,
    Sync {
        start: String,
        end: String,
        visibility: std::collections::HashMap<String, bool>,
    },
    Save {
        calendar: String,
        existing: Option<Existing>,
        draft: Draft,
    },
    Delete {
        calendar: String,
        existing: Existing,
    },
}
#[derive(Deserialize)]
pub(crate) struct Existing {
    id: String,
    etag: String,
}
#[derive(Deserialize)]
pub(crate) struct Draft {
    summary: String,
    location: String,
    description: String,
    start: String,
    end: String,
    #[serde(rename = "allDay")]
    all_day: bool,
    reminder: Option<i32>,
}

fn instant(value: &str) -> Result<OffsetDateTime> {
    OffsetDateTime::parse(value, &Rfc3339).map_err(|_| "Invalid event time.".into())
}
impl Draft {
    fn body(self) -> Result<Value> {
        let stamp = |s: &str| {
            if self.all_day {
                instant(&format!("{s}T00:00:00Z"))
            } else {
                instant(s)
            }
        };
        if self.summary.trim().is_empty() || stamp(&self.start)? >= stamp(&self.end)? {
            return Err("Enter a title and an end after the start.".into());
        }
        let field = if self.all_day { "date" } else { "dateTime" };
        let mut data = json!({"summary":self.summary.trim(),"location":self.location,"description":self.description,
            "start":{(field):self.start},"end":{(field):self.end}});
        if let Some(minutes) = self.reminder {
            data["reminders"] = match minutes {
                -2 => json!({"useDefault":true}),
                -1 => json!({"useDefault":false,"overrides":[]}),
                0..=40320 => {
                    json!({"useDefault":false,"overrides":[{"method":"popup","minutes":minutes}]})
                }
                _ => return Err("Invalid reminder.".into()),
            };
        }
        Ok(data)
    }
}

fn events_url(calendar: &str, id: Option<&str>) -> Result<Url> {
    let mut url = Url::parse(API).map_err(|e| e.to_string())?;
    let valid = |s: &str| {
        !matches!(s, "" | "." | "..") && s.len() <= 1024 && !s.chars().any(char::is_control)
    };
    if !valid(calendar) || id.is_some_and(|s| !valid(s)) {
        return Err("Invalid calendar or event.".into());
    }
    url.path_segments_mut()
        .map_err(|_| "Invalid URL.")?
        .pop_if_empty()
        .extend(["calendars", calendar, "events"])
        .extend(id);
    Ok(url)
}

async fn send(request: reqwest::RequestBuilder) -> Result<reqwest::Response> {
    let res = request
        .send()
        .await
        .map_err(|_| "Cannot reach Google Calendar. Check your connection.")?;
    match res.status() {
        s if s.is_success() => Ok(res),
        StatusCode::UNAUTHORIZED => Err("Reconnect your Google account.".into()),
        StatusCode::FORBIDDEN => {
            Err("Check calendar permissions and enable Calendar API in Google Cloud.".into())
        }
        StatusCode::PRECONDITION_FAILED | StatusCode::NOT_FOUND | StatusCode::GONE => {
            Err("Calendar changed elsewhere. Sync before editing again.".into())
        }
        s => Err(format!("Google Calendar returned {s}.")),
    }
}
async fn list(http: &Client, token: &str, url: Url) -> Result<Vec<Value>> {
    let mut rows = Vec::new();
    let mut next = url.clone();
    loop {
        let mut page: Value = send(http.get(next).bearer_auth(token))
            .await?
            .json()
            .await
            .map_err(|_| "Invalid Calendar response.")?;
        if let Some(items) = page["items"].as_array_mut() {
            rows.append(items);
        }
        let Some(cursor) = page["nextPageToken"].as_str() else {
            return Ok(rows);
        };
        next = url.clone();
        next.query_pairs_mut().append_pair("pageToken", cursor);
    }
}

#[tauri::command]
pub(crate) async fn calendar(window: tauri::Window, action: Action) -> Result<Value> {
    if window.label() != "main" {
        return Err("Open Calendar in Glance.".into());
    }
    let path = window
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("google-calendar.bin");
    if matches!(action, Action::Status) {
        return Ok(json!(path.is_file()));
    }
    let http = Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Cannot start Calendar.")?;
    let mut guard = SIGN_IN.lock().await;
    match action {
        Action::Connect => {
            if let Some(access) = auth::connect(window, &http, &path).await? {
                *guard = Some(access);
                return Ok(Value::Bool(true));
            }
            return Ok(Value::Bool(false));
        }
        Action::Disconnect => {
            if path.exists() {
                fs::remove_file(path).map_err(|_| "Cannot remove Google sign-in.")?;
            }
            *guard = None;
            return Ok(Value::Null);
        }
        _ => {}
    }
    let token = match guard.as_ref() {
        Some(access) if access.expires > std::time::Instant::now() => access.token.clone(),
        _ => guard
            .insert(auth::resume(&http, &path).await?)
            .token
            .clone(),
    };
    drop(guard);
    let request = match action {
        Action::Sync {
            start,
            end,
            visibility,
        } => {
            let span = instant(&end)? - instant(&start)?;
            if !span.is_positive() || span > time::Duration::days(44) {
                return Err("Invalid month.".into());
            }
            let mut url =
                Url::parse(&format!("{API}users/me/calendarList")).map_err(|e| e.to_string())?;
            url.query_pairs_mut()
                .append_pair("minAccessRole", "reader")
                .append_pair(
                    "fields",
                    "nextPageToken,items(id,summary,backgroundColor,accessRole,primary,selected)",
                );
            let mut calendars = list(&http, &token, url).await?;
            for cal in &mut calendars {
                let id = cal["id"].as_str().ok_or("Missing calendar ID.")?;
                let shown = visibility
                    .get(id)
                    .copied()
                    .unwrap_or(cal["selected"] == true || cal["primary"] == true);
                if shown {
                    let mut url = events_url(id, None)?;
                    const FIELDS: &str = concat!(
                        "nextPageToken,items(id,etag,summary,start,end,location,description,",
                        "recurringEventId,reminders,eventType,locked)"
                    );
                    url.query_pairs_mut().extend_pairs([
                        ("timeMin", start.as_str()),
                        ("timeMax", &end),
                        ("singleEvents", "true"),
                        ("maxResults", "2500"),
                        ("fields", FIELDS),
                    ]);
                    cal["events"] = Value::Array(list(&http, &token, url).await?);
                }
            }
            return Ok(Value::Array(calendars));
        }
        Action::Save {
            calendar,
            existing,
            draft,
        } => {
            let url = events_url(&calendar, existing.as_ref().map(|e| e.id.as_str()))?;
            match existing {
                Some(event) => http.patch(url).header("If-Match", event.etag),
                None => http.post(url),
            }
            .json(&draft.body()?)
        }
        Action::Delete { calendar, existing } => http
            .delete(events_url(&calendar, Some(&existing.id))?)
            .header("If-Match", existing.etag),
        _ => return Err("Invalid action.".into()),
    };
    send(request.bearer_auth(token)).await?;
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ids_are_single_segments() {
        assert!(events_url("..", None).is_err());
        assert_eq!(
            events_url("shared/a", Some("b?c")).unwrap().path(),
            "/calendar/v3/calendars/shared%2Fa/events/b%3Fc"
        );
    }
    #[test]
    fn all_day_updates_keep_existing_reminders() {
        let draft = Draft {
            summary: "Meeting".into(),
            location: String::new(),
            description: String::new(),
            start: "2026-03-29".into(),
            end: "2026-03-30".into(),
            all_day: true,
            reminder: None,
        };
        let body = draft.body().unwrap();
        assert_eq!(body["end"], json!({"date":"2026-03-30"}));
        assert!(body.get("reminders").is_none());
    }
}
