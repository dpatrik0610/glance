use std::{
    collections::HashSet,
    fs,
    io::{self, Write},
    path::Path,
    sync::Mutex,
};

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use tauri::{AppHandle, Manager, WebviewWindow};
use time::{Date, format_description::well_known::Iso8601};
use windows_sys::Win32::Globalization::{GetLocaleInfoEx, LOCALE_SINTLSYMBOL};

static STORE: Mutex<()> = Mutex::new(());
const FILE: &str = "ledger.json";

#[derive(Deserialize, Serialize)]
pub(super) struct MoneyData {
    pub(super) entries: Vec<Entry>,
    pub(super) bills: Vec<Bill>,
    pub(super) currency: String,
    pub(super) symbols: Vec<String>,
}

#[derive(Deserialize, Serialize)]
pub(super) struct Entry {
    #[serde(default)]
    id: String,
    #[serde(alias = "Date")]
    date: String,
    #[serde(alias = "Amount")]
    amount: f64,
    #[serde(alias = "Note")]
    note: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Bill {
    #[serde(default)]
    pub(super) id: String,
    #[serde(alias = "Name")]
    pub(super) name: String,
    #[serde(alias = "Amount")]
    pub(super) amount: f64,
    #[serde(alias = "Due")]
    pub(super) due: String,
    #[serde(alias = "Repeat")]
    pub(super) repeat: u8,
    #[serde(alias = "Kind")]
    pub(super) kind: String,
    #[serde(alias = "Remind", default = "remind_by_default")]
    pub(super) remind: bool,
    #[serde(alias = "Reminded")]
    pub(super) reminded: Option<String>,
    #[serde(alias = "Day", default)]
    pub(super) day: u8,
    #[serde(alias = "Currency", default = "forint")]
    pub(super) currency: String,
    #[serde(alias = "Paid")]
    pub(super) paid: Option<String>,
    pub(super) entry_id: Option<String>,
}

fn remind_by_default() -> bool {
    true
}

fn forint() -> String {
    "HUF".into()
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
struct Settings {
    currency: String,
    stock_symbols: Vec<String>,
}

fn region_currency() -> String {
    let mut buf = [0; 4];
    // SAFETY: Null selects the user locale. The buffer includes the terminating NUL.
    let len = unsafe {
        GetLocaleInfoEx(
            std::ptr::null(),
            LOCALE_SINTLSYMBOL,
            buf.as_mut_ptr(),
            buf.len() as i32,
        )
    };
    if len == 4 {
        let code = String::from_utf16_lossy(&buf[..3]);
        if "HUF EUR USD GBP CHF PLN CZK RON SEK NOK DKK ISK TRY JPY CNY KRW INR CAD AUD NZD HKD SGD MXN BRL ZAR ILS THB IDR MYR PHP"
            .split_ascii_whitespace()
            .any(|supported| supported == code)
        {
            return code;
        }
    }
    "EUR".into()
}

fn read<T: DeserializeOwned>(path: &Path) -> io::Result<Option<T>> {
    match fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str(raw.trim_start_matches('\u{feff}'))
            .map(Some)
            .map_err(|e| io::Error::other(format!("{}: {e}", path.display()))),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn import(legacy: &Path) -> io::Result<MoneyData> {
    let mut entries: Vec<Entry> = read(&legacy.join("money.json"))?.unwrap_or_default();
    let mut bills: Vec<Bill> = read(&legacy.join("bills.json"))?.unwrap_or_default();
    let settings: Option<Settings> = read(&legacy.join("settings.json"))?;
    let fresh = settings.is_none() && entries.is_empty() && bills.is_empty();
    let settings = settings.unwrap_or_default();
    let currency = if fresh {
        region_currency()
    } else if settings.currency.is_empty() {
        forint()
    } else {
        settings.currency
    };
    // WPF saves local calendar days as DateTime. Converting to UTC can shift the day.
    for (i, entry) in entries.iter_mut().enumerate() {
        entry.id = format!("legacy-entry-{i}");
        strip_time(&mut entry.date);
    }
    for (i, bill) in bills.iter_mut().enumerate() {
        bill.id = format!("legacy-bill-{i}");
        strip_time(&mut bill.due);
        for date in bill.reminded.iter_mut().chain(&mut bill.paid) {
            strip_time(date);
        }
        if bill.day == 0 {
            bill.day = parse_day(&bill.due)?.day();
        }
    }
    Ok(MoneyData {
        entries,
        bills,
        currency,
        symbols: settings.stock_symbols,
    })
}

fn strip_time(value: &mut String) {
    if let Some(index) = value.find('T') {
        value.truncate(index);
    }
}

fn parse_day(value: &str) -> io::Result<Date> {
    if value.len() != 10 || value.starts_with("0000") || value.as_bytes()[7] != b'-' {
        return Err(io::Error::other("Invalid calendar date"));
    }
    Date::parse(value, &Iso8601::DATE).map_err(io::Error::other)
}

fn valid_currency(code: &str) -> bool {
    code.len() == 3 && code.bytes().all(|c| c.is_ascii_uppercase())
}

fn validate(data: &MoneyData) -> io::Result<()> {
    if !valid_currency(&data.currency) {
        return Err(io::Error::other("Invalid home currency"));
    }
    let mut ids = HashSet::new();
    let mut expenses = HashSet::new();
    for entry in &data.entries {
        if entry.id.is_empty()
            || !ids.insert(&entry.id)
            || !entry.amount.is_finite()
            || entry.amount == 0.
        {
            return Err(io::Error::other("Invalid budget entry"));
        }
        parse_day(&entry.date)?;
        if entry.amount < 0. {
            expenses.insert(&entry.id);
        }
    }
    for bill in &data.bills {
        if bill.id.is_empty()
            || !ids.insert(&bill.id)
            || bill.name.trim().is_empty()
            || !bill.amount.is_finite()
            || bill.amount <= 0.
            || bill.repeat > 4
            || !(1..=31).contains(&bill.day)
            || !valid_currency(&bill.currency)
        {
            return Err(io::Error::other("Invalid bill"));
        }
        parse_day(&bill.due)?;
        if let Some(id) = &bill.entry_id
            && (bill.paid.is_none() || !expenses.remove(id))
        {
            return Err(io::Error::other("Invalid bill payment link"));
        }
        if let Some(date) = &bill.paid {
            parse_day(date)?;
        }
        if let Some(date) = &bill.reminded {
            parse_day(date)?;
        }
    }
    Ok(())
}

fn save(dir: &Path, data: &MoneyData) -> io::Result<()> {
    validate(data)?;
    fs::create_dir_all(dir)?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    {
        let mut writer = io::BufWriter::new(&mut file);
        serde_json::to_writer(&mut writer, data)?;
        writer.flush()?;
    }
    file.as_file().sync_all()?;
    file.persist(dir.join(FILE))?;
    Ok(())
}

fn load_from(dir: &Path, legacy: &Path) -> io::Result<MoneyData> {
    if let Some(data) = read(&dir.join(FILE))? {
        validate(&data)?;
        return Ok(data);
    }
    let data = import(legacy)?;
    save(dir, &data)?;
    Ok(data)
}

fn load(app: &AppHandle) -> Result<MoneyData, String> {
    let _guard = STORE.lock().map_err(|e| e.to_string())?;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let legacy = app
        .path()
        .data_dir()
        .map_err(|e| e.to_string())?
        .join("Glance");
    let data = load_from(&dir, &legacy).map_err(|e| format!("Could not load Money: {e}"))?;
    crate::reminders::update(app, &data);
    Ok(data)
}

pub(super) fn schedule_reminders(app: &AppHandle) -> Result<(), String> {
    load(app).map(drop)
}

#[tauri::command]
pub(super) async fn money_load(window: WebviewWindow) -> Result<MoneyData, String> {
    if window.label() != "main" {
        return Err("Only the main window can read Money.".into());
    }
    load(window.app_handle())
}

#[tauri::command]
pub(super) async fn money_save(window: WebviewWindow, data: MoneyData) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the main window can save Money.".into());
    }
    let dir = window.path().app_data_dir().map_err(|e| e.to_string())?;
    let _guard = STORE.lock().map_err(|e| e.to_string())?;
    save(&dir, &data).map_err(|e| format!("Could not save Money: {e}"))?;
    crate::reminders::update(window.app_handle(), &data);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_once_preserving_local_dates_and_legacy_defaults() -> io::Result<()> {
        let root = tempfile::tempdir()?;
        let old = root.path();
        let dir = old.join("new");
        let entries = r#"[{"Amount":-45.5,"Date":"2024-02-29T00:00:00+01:00","Note":"Lunch"}]"#;
        fs::write(old.join("money.json"), entries)?;
        fs::write(
            old.join("bills.json"),
            r#"[{"Amount":4500,"Due":"2026-01-31T00:00:00","Name":"Gym","Repeat":0,"Kind":"Subscription","Paid":"2025-12-31T00:00:00"}]"#,
        )?;
        fs::write(
            old.join("settings.json"),
            r#"{"Currency":"EUR","StockSymbols":["MSFT"]}"#,
        )?;
        let mut data = load_from(&dir, old)?;
        assert_eq!(data.currency, "EUR");
        assert_eq!(data.symbols, ["MSFT"]);
        assert_eq!(data.entries[0].date, "2024-02-29");
        assert_eq!(data.bills[0].day, 31);
        assert!(data.bills[0].remind);
        assert_eq!(data.bills[0].currency, "HUF");
        assert_eq!(data.bills[0].paid.as_deref(), Some("2025-12-31"));
        data.bills[0].entry_id = Some(data.entries[0].id.clone());
        save(&dir, &data)?;
        let loaded = load_from(&dir, old)?;
        assert_eq!(
            loaded.bills[0].entry_id.as_ref(),
            Some(&loaded.entries[0].id)
        );
        assert_eq!(fs::read_to_string(old.join("money.json"))?, entries);
        Ok(())
    }

    #[test]
    fn failed_import_or_save_preserves_previous_files() -> io::Result<()> {
        let root = tempfile::tempdir()?;
        let old = root.path();
        let dir = old.join("new");
        fs::write(old.join("money.json"), "[")?;
        assert!(load_from(&dir, old).is_err());
        assert!(!dir.join(FILE).exists());
        fs::write(
            old.join("money.json"),
            r#"[{"Amount":1,"Date":"2026-02-28","Note":""}]"#,
        )?;
        let mut data = load_from(&dir, old)?;
        assert_eq!(data.currency, "HUF");
        data.entries[0].date = "2026-02-29".into();
        assert!(save(&dir, &data).is_err());
        assert_eq!(load_from(&dir, old)?.entries[0].date, "2026-02-28");
        fs::write(dir.join(FILE), "{")?;
        assert!(load_from(&dir, old).is_err());
        assert_eq!(fs::read_to_string(dir.join(FILE))?, "{");
        Ok(())
    }
}
