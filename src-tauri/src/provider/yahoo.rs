//! Yahoo Finance through its public, unofficial endpoints. They can change
//! without notice: parsing is kept in pure functions covered by fixture tests.

use super::market::{self, Period, TradingPeriods};
use super::{
    now_unix, range_of, AssetKind, ChartRange, History, ProviderError, Quote, QuoteProvider, SearchResult,
};
use serde::Deserialize;
use std::time::Duration;

const CHART_URL: &str = "https://query1.finance.yahoo.com/v8/finance/chart/";
const SEARCH_URL: &str = "https://query1.finance.yahoo.com/v1/finance/search";
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) stock-checker";
const DAY: i64 = 24 * 60 * 60;

pub struct YahooProvider {
    client: reqwest::Client,
}

impl YahooProvider {
    pub fn new() -> Result<Self, ProviderError> {
        let client = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs(10))
            .connect_timeout(Duration::from_secs(5))
            .build()
            .map_err(|e| ProviderError::Network(e.to_string()))?;
        Ok(Self { client })
    }

    async fn get_text(&self, url: &str, query: &[(&str, &str)]) -> Result<(u16, String), ProviderError> {
        let response = self
            .client
            .get(url)
            .query(query)
            .send()
            .await
            .map_err(|e| ProviderError::Network(short_error(&e)))?;
        let status = response.status().as_u16();
        if status == 429 {
            return Err(ProviderError::RateLimited);
        }
        let body = response
            .text()
            .await
            .map_err(|e| ProviderError::Network(short_error(&e)))?;
        Ok((status, body))
    }
}

fn short_error(e: &reqwest::Error) -> String {
    if e.is_timeout() {
        "timeout".into()
    } else if e.is_connect() {
        "connection failed".into()
    } else {
        "request failed".into()
    }
}

impl QuoteProvider for YahooProvider {
    async fn search(&self, query: &str) -> Result<Vec<SearchResult>, ProviderError> {
        let (status, body) = self
            .get_text(
                SEARCH_URL,
                &[
                    ("q", query),
                    ("quotesCount", "12"),
                    ("newsCount", "0"),
                    ("listsCount", "0"),
                ],
            )
            .await?;
        if status >= 400 {
            return Err(ProviderError::Network(format!("HTTP {status}")));
        }
        parse_search(&body)
    }

    async fn fetch_quote(&self, symbol: &str, kind: AssetKind) -> Result<Quote, ProviderError> {
        // Two days of 5 minute points give a full rolling 24 hours for crypto.
        let (range, interval) = match kind {
            AssetKind::Crypto => ("2d", "5m"),
            _ => ("1d", "2m"),
        };
        let url = format!("{CHART_URL}{}", encode_path(symbol));
        let (status, body) = self
            .get_text(&url, &[("range", range), ("interval", interval)])
            .await?;
        if status >= 400 && status != 404 {
            return Err(ProviderError::Network(format!("HTTP {status}")));
        }
        parse_chart(&body, symbol, now_unix())
    }

    async fn fetch_history(&self, symbol: &str, range: ChartRange, detail: bool) -> Result<History, ProviderError> {
        if !detail {
            let (range_param, interval) = history_params(range);
            return self.history_request(symbol, range, &[("range", range_param), ("interval", interval)]).await;
        }
        // The large chart gets the finest data Yahoo keeps: hourly points for
        // the last two years (its limit), daily points before.
        match range {
            ChartRange::Ytd => self.history_request(symbol, range, &[("range", "ytd"), ("interval", "60m")]).await,
            ChartRange::Year => self.history_request(symbol, range, &[("range", "1y"), ("interval", "60m")]).await,
            ChartRange::FiveYears | ChartRange::All => {
                let now = now_unix().to_string();
                // `range=max` falls back to monthly points whatever the
                // interval: explicit dates give the full daily history.
                let daily_query: Vec<(&str, &str)> = if range == ChartRange::All {
                    vec![("period1", "0"), ("period2", &now), ("interval", "1d")]
                } else {
                    vec![("range", "5y"), ("interval", "1d")]
                };
                let (daily, hourly) = tokio::join!(
                    self.history_request(symbol, range, &daily_query),
                    self.history_request(symbol, range, &[("range", "2y"), ("interval", "60m")]),
                );
                let daily = daily?;
                Ok(match hourly {
                    Ok(hourly) => merge_histories(daily, hourly),
                    Err(_) => daily,
                })
            }
            _ => {
                let (range_param, interval) = history_params(range);
                self.history_request(symbol, range, &[("range", range_param), ("interval", interval)]).await
            }
        }
    }
}

impl YahooProvider {
    async fn history_request(
        &self,
        symbol: &str,
        range: ChartRange,
        query: &[(&str, &str)],
    ) -> Result<History, ProviderError> {
        let url = format!("{CHART_URL}{}", encode_path(symbol));
        let (status, body) = self.get_text(&url, query).await?;
        if status >= 400 && status != 404 {
            return Err(ProviderError::Network(format!("HTTP {status}")));
        }
        parse_history(&body, symbol, range)
    }
}

/// Keeps the coarse points older than the first fine point, then the fine
/// points. The reference price stays the coarse one (start of the period).
pub fn merge_histories(coarse: History, fine: History) -> History {
    let Some(start) = fine.points.first().map(|p| p.0) else { return coarse };
    let mut points: Vec<(i64, f64)> = coarse.points.into_iter().filter(|p| p.0 < start).collect();
    points.extend(fine.points);
    History { points, ..coarse }
}

/// Yahoo `range` and `interval` for the small charts: about 100 to 250 points.
fn history_params(range: ChartRange) -> (&'static str, &'static str) {
    match range {
        ChartRange::Day => ("1d", "2m"),
        ChartRange::FiveDays => ("5d", "15m"),
        ChartRange::Month => ("1mo", "60m"),
        ChartRange::Ytd => ("ytd", "1d"),
        ChartRange::Year => ("1y", "1d"),
        ChartRange::FiveYears => ("5y", "1wk"),
        ChartRange::All => ("max", "1mo"),
    }
}

/// Percent-encodes a ticker for use in a URL path (tickers like `BTC-USD` or `^GSPC`).
fn encode_path(symbol: &str) -> String {
    symbol
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'=' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[derive(Deserialize)]
struct ChartEnvelope {
    chart: ChartBody,
}

#[derive(Deserialize)]
struct ChartBody {
    result: Option<Vec<ChartResult>>,
    error: Option<ChartError>,
}

#[derive(Deserialize)]
struct ChartError {
    code: Option<String>,
    description: Option<String>,
}

#[derive(Deserialize)]
struct ChartResult {
    meta: Meta,
    timestamp: Option<Vec<i64>>,
    indicators: Option<Indicators>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Meta {
    symbol: Option<String>,
    currency: Option<String>,
    exchange_name: Option<String>,
    full_exchange_name: Option<String>,
    instrument_type: Option<String>,
    regular_market_price: Option<f64>,
    chart_previous_close: Option<f64>,
    previous_close: Option<f64>,
    regular_market_day_high: Option<f64>,
    regular_market_day_low: Option<f64>,
    regular_market_time: Option<i64>,
    short_name: Option<String>,
    long_name: Option<String>,
    price_hint: Option<u32>,
    current_trading_period: Option<RawPeriods>,
    exchange_data_delayed_by: Option<u32>,
}

#[derive(Deserialize)]
struct RawPeriods {
    pre: RawPeriod,
    regular: RawPeriod,
    post: RawPeriod,
}

#[derive(Deserialize)]
struct RawPeriod {
    start: i64,
    end: i64,
}

#[derive(Deserialize)]
struct Indicators {
    quote: Vec<IndicatorQuote>,
}

#[derive(Deserialize)]
struct IndicatorQuote {
    close: Option<Vec<Option<f64>>>,
}

/// First chart result, or the error the response describes.
fn first_result(body: &str, requested: &str) -> Result<ChartResult, ProviderError> {
    let envelope: ChartEnvelope =
        serde_json::from_str(body).map_err(|e| ProviderError::Parse(e.to_string()))?;
    match envelope.chart.result.and_then(|mut r| if r.is_empty() { None } else { Some(r.remove(0)) }) {
        Some(r) => Ok(r),
        None => {
            let not_found = envelope
                .chart
                .error
                .map(|e| {
                    e.code.as_deref() == Some("Not Found")
                        || e.description.unwrap_or_default().contains("No data")
                })
                .unwrap_or(true);
            Err(if not_found {
                ProviderError::NotFound(requested.to_string())
            } else {
                ProviderError::Parse("empty chart".into())
            })
        }
    }
}

/// Pairs timestamps with closes, skipping gaps.
fn points_of(timestamp: Option<Vec<i64>>, indicators: Option<Indicators>) -> Vec<(i64, f64)> {
    let closes = indicators
        .and_then(|i| i.quote.into_iter().next())
        .and_then(|q| q.close)
        .unwrap_or_default();
    timestamp
        .unwrap_or_default()
        .into_iter()
        .zip(closes)
        .filter_map(|(t, c)| c.filter(|v| v.is_finite()).map(|v| (t, v)))
        .collect()
}

pub fn parse_history(body: &str, requested: &str, range: ChartRange) -> Result<History, ProviderError> {
    let result = first_result(body, requested)?;
    let points = points_of(result.timestamp, result.indicators);
    let first = points
        .first()
        .map(|p| p.1)
        .ok_or_else(|| ProviderError::NotFound(requested.to_string()))?;
    // The close before the period is the natural base (last year's close for
    // YTD). Over the full history it is not meaningful: use the first point.
    let reference_price = match range {
        ChartRange::All => first,
        _ => result.meta.chart_previous_close.filter(|v| v.is_finite() && *v > 0.0).unwrap_or(first),
    };
    Ok(History {
        symbol: result.meta.symbol.unwrap_or_else(|| requested.to_string()),
        range,
        reference_price,
        points,
    })
}

pub fn parse_chart(body: &str, requested: &str, now: i64) -> Result<Quote, ProviderError> {
    let result = first_result(body, requested)?;
    let meta = result.meta;
    let exchange_code = meta.exchange_name.clone().unwrap_or_default();
    let kind = match meta.instrument_type.as_deref() {
        Some("CRYPTOCURRENCY") => AssetKind::Crypto,
        Some("ETF") => AssetKind::Etf,
        _ => AssetKind::Stock,
    };

    let mut points = points_of(result.timestamp, result.indicators);

    let price = meta
        .regular_market_price
        .or_else(|| points.last().map(|p| p.1))
        .ok_or_else(|| ProviderError::Parse("no price".into()))?;

    let (reference_price, day_high, day_low) = if kind == AssetKind::Crypto {
        let latest = points.last().map(|p| p.0).unwrap_or(now);
        points.retain(|p| p.0 >= latest - DAY);
        let reference = points.first().map(|p| p.1).unwrap_or(price);
        let (hi, lo) = range_of(&points);
        (reference, hi, lo)
    } else {
        let reference = meta
            .previous_close
            .or(meta.chart_previous_close)
            .unwrap_or(price);
        let (hi, lo) = range_of(&points);
        (
            reference,
            meta.regular_market_day_high.or(hi),
            meta.regular_market_day_low.or(lo),
        )
    };

    let periods = meta.current_trading_period.map(|p| TradingPeriods {
        pre: Period { start: p.pre.start, end: p.pre.end },
        regular: Period { start: p.regular.start, end: p.regular.end },
        post: Period { start: p.post.start, end: p.post.end },
    });

    let change = price - reference_price;
    let change_percent = if reference_price != 0.0 {
        change / reference_price * 100.0
    } else {
        0.0
    };
    let delayed_minutes = meta
        .exchange_data_delayed_by
        .filter(|d| *d > 0)
        .or_else(|| market::known_delay_minutes(&exchange_code));

    Ok(Quote {
        symbol: meta.symbol.unwrap_or_else(|| requested.to_string()),
        name: meta
            .long_name
            .or(meta.short_name)
            .unwrap_or_else(|| requested.to_string()),
        currency: meta.currency.unwrap_or_default().to_uppercase(),
        exchange: market::exchange_display_name(&exchange_code, meta.full_exchange_name.as_deref()),
        kind,
        price,
        reference_price,
        change,
        change_percent,
        day_high,
        day_low,
        market_state: market::market_state(kind, periods.as_ref(), now),
        delayed_minutes,
        price_hint: meta.price_hint.unwrap_or(2).min(8),
        points,
        market_time: meta.regular_market_time.unwrap_or(now),
    })
}

#[derive(Deserialize)]
struct SearchEnvelope {
    quotes: Option<Vec<SearchQuote>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchQuote {
    symbol: Option<String>,
    quote_type: Option<String>,
    exchange: Option<String>,
    exch_disp: Option<String>,
    shortname: Option<String>,
    longname: Option<String>,
}

pub fn parse_search(body: &str) -> Result<Vec<SearchResult>, ProviderError> {
    let envelope: SearchEnvelope =
        serde_json::from_str(body).map_err(|e| ProviderError::Parse(e.to_string()))?;
    let results = envelope
        .quotes
        .unwrap_or_default()
        .into_iter()
        .filter_map(|q| {
            let symbol = q.symbol?;
            let exchange = q.exchange.unwrap_or_default();
            let kind = match q.quote_type.as_deref()? {
                "EQUITY" => AssetKind::Stock,
                "ETF" => AssetKind::Etf,
                "CRYPTOCURRENCY" => AssetKind::Crypto,
                _ => return None,
            };
            if !market::is_supported_exchange(&exchange) {
                return None;
            }
            let name = q
                .longname
                .or(q.shortname)
                .filter(|n| !n.trim().is_empty())
                .unwrap_or_else(|| symbol.clone());
            Some(SearchResult {
                exchange: market::exchange_display_name(&exchange, q.exch_disp.as_deref()),
                symbol,
                name,
                kind,
            })
        })
        .collect();
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider::MarketState;

    const AAPL: &str = include_str!("../../tests/fixtures/chart_aapl.json");
    const SHOP_TO: &str = include_str!("../../tests/fixtures/chart_shop_to.json");
    const BTC: &str = include_str!("../../tests/fixtures/chart_btc_usd.json");
    const NOT_FOUND: &str = include_str!("../../tests/fixtures/chart_not_found.json");
    const SEARCH_SHOPIFY: &str = include_str!("../../tests/fixtures/search_shopify.json");
    const SEARCH_BITCOIN: &str = include_str!("../../tests/fixtures/search_bitcoin.json");

    #[test]
    fn parses_us_stock() {
        let q = parse_chart(AAPL, "AAPL", 0).unwrap();
        assert_eq!(q.symbol, "AAPL");
        assert_eq!(q.currency, "USD");
        assert_eq!(q.exchange, "NASDAQ");
        assert_eq!(q.kind, AssetKind::Stock);
        assert!(q.price > 0.0);
        assert!(q.reference_price > 0.0);
        assert!(!q.points.is_empty());
        assert!((q.change - (q.price - q.reference_price)).abs() < 1e-9);
        assert_eq!(q.delayed_minutes, None);
        assert_eq!(q.market_state, MarketState::Closed);
    }

    #[test]
    fn parses_tsx_stock_with_delay() {
        let q = parse_chart(SHOP_TO, "SHOP.TO", 0).unwrap();
        assert_eq!(q.currency, "CAD");
        assert_eq!(q.exchange, "TSX");
        assert_eq!(q.delayed_minutes, Some(15));
        assert!(q.day_high.unwrap() >= q.day_low.unwrap());
    }

    #[test]
    fn crypto_keeps_last_24_hours() {
        let q = parse_chart(BTC, "BTC-USD", 0).unwrap();
        assert_eq!(q.kind, AssetKind::Crypto);
        assert_eq!(q.market_state, MarketState::Always);
        let first = q.points.first().unwrap().0;
        let last = q.points.last().unwrap().0;
        assert!(last - first <= DAY);
        assert!(last - first > DAY - 3600);
        assert_eq!(q.reference_price, q.points[0].1);
    }

    #[test]
    fn market_state_uses_trading_periods() {
        // Middle of the regular session recorded in the fixture.
        let raw: serde_json::Value = serde_json::from_str(AAPL).unwrap();
        let regular = &raw["chart"]["result"][0]["meta"]["currentTradingPeriod"]["regular"];
        let mid = (regular["start"].as_i64().unwrap() + regular["end"].as_i64().unwrap()) / 2;
        let q = parse_chart(AAPL, "AAPL", mid).unwrap();
        assert_eq!(q.market_state, MarketState::Open);
    }

    #[test]
    fn unknown_symbol_is_not_found() {
        assert_eq!(
            parse_chart(NOT_FOUND, "NOPE", 0),
            Err(ProviderError::NotFound("NOPE".into()))
        );
    }

    #[test]
    fn invalid_json_is_parse_error() {
        assert!(matches!(parse_chart("<html>", "X", 0), Err(ProviderError::Parse(_))));
    }

    #[test]
    fn search_by_name_finds_us_and_tsx_listings() {
        let results = parse_search(SEARCH_SHOPIFY).unwrap();
        let symbols: Vec<&str> = results.iter().map(|r| r.symbol.as_str()).collect();
        assert!(symbols.contains(&"SHOP"));
        assert!(symbols.contains(&"SHOP.TO"));
        // Cboe Canada listings (.NE) are out of scope.
        assert!(!symbols.iter().any(|s| s.ends_with(".NE")));
        let shop = results.iter().find(|r| r.symbol == "SHOP").unwrap();
        assert_eq!(shop.exchange, "NASDAQ");
        assert_eq!(shop.kind, AssetKind::Stock);
    }

    #[test]
    fn search_finds_crypto_and_skips_futures() {
        let results = parse_search(SEARCH_BITCOIN).unwrap();
        let btc = results.iter().find(|r| r.symbol == "BTC-USD").unwrap();
        assert_eq!(btc.kind, AssetKind::Crypto);
        assert!(!results.iter().any(|r| r.symbol.ends_with("=F")));
    }

    #[test]
    fn history_starts_from_close_before_period() {
        let h = parse_history(AAPL, "AAPL", ChartRange::FiveDays).unwrap();
        let raw: serde_json::Value = serde_json::from_str(AAPL).unwrap();
        let previous = raw["chart"]["result"][0]["meta"]["chartPreviousClose"].as_f64().unwrap();
        assert_eq!(h.reference_price, previous);
        assert!(!h.points.is_empty());
        let all = parse_history(AAPL, "AAPL", ChartRange::All).unwrap();
        assert_eq!(all.reference_price, all.points[0].1);
        assert_eq!(
            parse_history(NOT_FOUND, "NOPE", ChartRange::Year),
            Err(ProviderError::NotFound("NOPE".into()))
        );
    }

    #[test]
    fn merge_keeps_older_coarse_points_then_fine_ones() {
        let h = |reference: f64, points: Vec<(i64, f64)>| History {
            symbol: "X".into(),
            range: ChartRange::All,
            reference_price: reference,
            points,
        };
        let merged = merge_histories(h(1.0, vec![(0, 1.0), (10, 2.0), (20, 3.0)]), h(9.0, vec![(15, 2.5), (16, 2.6)]));
        assert_eq!(merged.points, vec![(0, 1.0), (10, 2.0), (15, 2.5), (16, 2.6)]);
        assert_eq!(merged.reference_price, 1.0);
        let unchanged = merge_histories(h(1.0, vec![(0, 1.0)]), h(9.0, vec![]));
        assert_eq!(unchanged.points, vec![(0, 1.0)]);
    }

    #[test]
    fn encodes_symbols() {
        assert_eq!(encode_path("BTC-USD"), "BTC-USD");
        assert_eq!(encode_path("^GSPC"), "%5EGSPC");
        assert_eq!(encode_path("SHOP.TO"), "SHOP.TO");
    }
}
