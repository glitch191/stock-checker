//! Market data sources. The app talks to a `QuoteProvider`; Yahoo Finance is the
//! real source and `DemoProvider` serves fictional data for offline use.

use serde::{Deserialize, Serialize};
use std::fmt;
use std::future::Future;

pub mod demo;
pub mod market;
pub mod yahoo;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum AssetKind {
    Stock,
    Etf,
    Crypto,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum MarketState {
    Pre,
    Open,
    Post,
    Closed,
    /// Trades around the clock (cryptocurrencies).
    Always,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub symbol: String,
    pub name: String,
    /// Human readable exchange name, for example "NASDAQ" or "Toronto".
    pub exchange: String,
    pub kind: AssetKind,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Quote {
    pub symbol: String,
    pub name: String,
    pub currency: String,
    pub exchange: String,
    pub kind: AssetKind,
    pub price: f64,
    /// Previous close for stocks, price 24 hours ago for cryptocurrencies.
    pub reference_price: f64,
    pub change: f64,
    pub change_percent: f64,
    pub day_high: Option<f64>,
    pub day_low: Option<f64>,
    pub market_state: MarketState,
    pub delayed_minutes: Option<u32>,
    /// Number of decimals the source recommends for this instrument.
    pub price_hint: u32,
    /// Intraday points as `[unix seconds, price]`.
    pub points: Vec<(i64, f64)>,
    /// Unix seconds of the last trade reported by the source.
    pub market_time: i64,
}

/// Period shown by the charts and used for the displayed change.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash, Default)]
pub enum ChartRange {
    /// Today (the last 24 hours for cryptocurrencies), served by the live quote.
    #[default]
    Day,
    FiveDays,
    Month,
    Ytd,
    Year,
    FiveYears,
    All,
}

/// Price history over a period, oldest point first.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct History {
    pub symbol: String,
    pub range: ChartRange,
    /// Price at the start of the period: the change is measured from it.
    pub reference_price: f64,
    /// Points as `[unix seconds, price]`.
    pub points: Vec<(i64, f64)>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ProviderError {
    Network(String),
    RateLimited,
    NotFound(String),
    Parse(String),
}

impl fmt::Display for ProviderError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ProviderError::Network(msg) => write!(f, "Cannot reach the data source ({msg})."),
            ProviderError::RateLimited => {
                write!(f, "The data source is limiting requests. Retrying later.")
            }
            ProviderError::NotFound(symbol) => write!(f, "No data found for {symbol}."),
            ProviderError::Parse(msg) => write!(f, "Unexpected response from the data source ({msg})."),
        }
    }
}

pub trait QuoteProvider: Send + Sync {
    /// Finds instruments by company name or ticker.
    fn search(
        &self,
        query: &str,
    ) -> impl Future<Output = Result<Vec<SearchResult>, ProviderError>> + Send;

    /// Returns the latest quote with today's intraday points
    /// (the last 24 hours for cryptocurrencies).
    fn fetch_quote(
        &self,
        symbol: &str,
        kind: AssetKind,
    ) -> impl Future<Output = Result<Quote, ProviderError>> + Send;

    /// Returns the price history of a symbol over a period. With `detail`,
    /// long periods come with one point per trading day (for the large chart).
    fn fetch_history(
        &self,
        symbol: &str,
        range: ChartRange,
        detail: bool,
    ) -> impl Future<Output = Result<History, ProviderError>> + Send;
}

/// Static dispatch over the available providers.
pub enum Provider {
    Yahoo(yahoo::YahooProvider),
    Demo(demo::DemoProvider),
}

impl Provider {
    pub fn is_demo(&self) -> bool {
        matches!(self, Provider::Demo(_))
    }

    pub async fn search(&self, query: &str) -> Result<Vec<SearchResult>, ProviderError> {
        match self {
            Provider::Yahoo(p) => p.search(query).await,
            Provider::Demo(p) => p.search(query).await,
        }
    }

    pub async fn fetch_quote(&self, symbol: &str, kind: AssetKind) -> Result<Quote, ProviderError> {
        match self {
            Provider::Yahoo(p) => p.fetch_quote(symbol, kind).await,
            Provider::Demo(p) => p.fetch_quote(symbol, kind).await,
        }
    }

    pub async fn fetch_history(&self, symbol: &str, range: ChartRange, detail: bool) -> Result<History, ProviderError> {
        match self {
            Provider::Yahoo(p) => p.fetch_history(symbol, range, detail).await,
            Provider::Demo(p) => p.fetch_history(symbol, range, detail).await,
        }
    }
}

pub fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Day high and low computed from points, used when the source does not provide them.
pub fn range_of(points: &[(i64, f64)]) -> (Option<f64>, Option<f64>) {
    let mut iter = points.iter().map(|p| p.1);
    let first = match iter.next() {
        Some(v) => v,
        None => return (None, None),
    };
    let (lo, hi) = iter.fold((first, first), |(lo, hi), v| (lo.min(v), hi.max(v)));
    (Some(hi), Some(lo))
}
