use std::{sync::LazyLock, time::Duration};

use reqwest::{Client, StatusCode, redirect};
use serde::Serialize;
use serde_json::Value;

static CLIENT: LazyLock<Result<Client, reqwest::Error>> = LazyLock::new(|| {
    Client::builder()
        .user_agent("Mozilla/5.0")
        .redirect(redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
});

const INVALID_RESPONSE: &str = "Unexpected quote data from Yahoo Finance.";
const UNAVAILABLE: &str = "Yahoo Finance is unavailable. Try again later.";

#[derive(Serialize)]
pub(crate) struct Quote {
    symbol: String,
    name: String,
    currency: String,
    price: f64,
    change: Option<f64>,
    closes: Vec<Option<f64>>,
    timestamps: Vec<i64>,
}

fn parse_quote(symbol: &str, body: &[u8]) -> Result<Option<Quote>, &'static str> {
    let data: Value = serde_json::from_slice(body).map_err(|_| INVALID_RESPONSE)?;
    let chart = &data["chart"];
    if chart["error"]["code"] == "Not Found" {
        return Ok(None);
    }
    let result = &chart["result"][0];
    let meta = &result["meta"];
    let price = meta["regularMarketPrice"]
        .as_f64()
        .ok_or(INVALID_RESPONSE)?;
    let closes: Vec<_> = result["indicators"]["quote"][0]["close"]
        .as_array()
        .into_iter()
        .flatten()
        .map(Value::as_f64)
        .collect();
    let timestamps = result["timestamp"]
        .as_array()
        .into_iter()
        .flatten()
        .map_while(Value::as_i64)
        .take_while(|timestamp| (0..=253_402_300_799).contains(timestamp))
        .collect();
    let change = meta["regularMarketChangePercent"].as_f64().or_else(|| {
        let previous = *closes.iter().rev().flatten().nth(1)?;
        (previous > 0.0).then_some((price - previous) / previous * 100.0)
    });
    let symbol = meta["symbol"].as_str().unwrap_or(symbol);
    Ok(Some(Quote {
        symbol: symbol.to_owned(),
        name: meta["shortName"]
            .as_str()
            .or_else(|| meta["longName"].as_str())
            .unwrap_or_default()
            .into(),
        currency: meta["currency"].as_str().unwrap_or_default().into(),
        price,
        change,
        closes,
        timestamps,
    }))
}

pub(crate) fn valid_symbol(symbol: &str) -> bool {
    symbol.len() <= 32
        && symbol.bytes().any(|b| b.is_ascii_alphanumeric())
        && symbol
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-^=&".contains(&b))
}

#[tauri::command]
pub(crate) async fn stock_quote(symbol: String) -> Result<Option<Quote>, &'static str> {
    if !valid_symbol(&symbol) {
        return Err("Enter a stock or index symbol, such as AAPL or ^GSPC.");
    }
    let mut response = CLIENT
        .as_ref()
        .map_err(|_| UNAVAILABLE)?
        .get(format!(
            "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?range=3mo&interval=1d"
        ))
        .send()
        .await
        .map_err(|_| UNAVAILABLE)?;
    match response.status() {
        StatusCode::NOT_FOUND => return Ok(None),
        StatusCode::TOO_MANY_REQUESTS => {
            return Err("Yahoo Finance rate limit reached. Try again later.");
        }
        StatusCode::OK => (),
        _ => return Err(UNAVAILABLE),
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if body.len() + chunk.len() > 128 * 1024 {
            return Err(INVALID_RESPONSE);
        }
        body.extend_from_slice(&chunk);
    }
    parse_quote(&symbol, &body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requests a live quote from Yahoo Finance"]
    fn fetches_live_quote_and_history() {
        let quote = tauri::async_runtime::block_on(stock_quote("MSFT".into()))
            .unwrap()
            .unwrap();
        assert_eq!(quote.symbol, "MSFT");
        assert!(quote.price > 0.0);
        assert!(quote.closes.iter().flatten().count() > 1);
        assert_eq!(quote.timestamps.len(), quote.closes.len());
    }

    #[test]
    fn symbols_allow_indices_and_exchange_suffixes_but_no_path_or_query() {
        assert!(
            ["AAPL", "OTP.BD", "^GSPC", "BTC-USD", "ES=F"]
                .into_iter()
                .all(valid_symbol)
        );
        assert!(
            ["", "..", "AAPL?x=1", "/MSFT", "X%2F"]
                .into_iter()
                .all(|s| !valid_symbol(s))
        );
    }

    #[test]
    fn daily_change_skips_missing_closes_but_preserves_gaps_in_graph() {
        let quote = parse_quote(
            "aapl",
            br#"{"chart":{"result":[{"meta":{"symbol":"AAPL","regularMarketPrice":110},
            "indicators":{"quote":[{"close":[90,100,null,110]}]}}]}}"#,
        )
        .unwrap()
        .unwrap();
        assert_eq!(quote.change, Some(10.0));
        assert_eq!(quote.closes, [Some(90.0), Some(100.0), None, Some(110.0)]);
    }

    #[test]
    fn distinguishes_unknown_symbols_from_invalid_responses() {
        assert!(
            parse_quote(
                "X",
                br#"{"chart":{"result":null,"error":{"code":"Not Found"}}}"#
            )
            .unwrap()
            .is_none()
        );
        assert!(parse_quote("X", b"{}").is_err());
    }
}
