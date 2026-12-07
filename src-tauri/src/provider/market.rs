//! Exchange rules: market state from trading periods, supported exchanges and
//! known data delays.

use super::{AssetKind, MarketState};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Period {
    pub start: i64,
    pub end: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TradingPeriods {
    pub pre: Period,
    pub regular: Period,
    pub post: Period,
}

/// Market state at `now` (unix seconds). The periods come from the data source,
/// so holidays and early closes are handled without a hard-coded calendar.
pub fn market_state(kind: AssetKind, periods: Option<&TradingPeriods>, now: i64) -> MarketState {
    if kind == AssetKind::Crypto {
        return MarketState::Always;
    }
    let Some(p) = periods else {
        return MarketState::Closed;
    };
    let within = |period: &Period| period.start < period.end && now >= period.start && now < period.end;
    if within(&p.regular) {
        MarketState::Open
    } else if within(&p.pre) {
        MarketState::Pre
    } else if within(&p.post) {
        MarketState::Post
    } else {
        MarketState::Closed
    }
}

/// Yahoo exchange codes for the supported markets.
const US_EXCHANGES: &[&str] = &["NMS", "NGM", "NCM", "NYQ", "ASE", "PCX", "BTS", "NAS"];
const CANADIAN_EXCHANGES: &[&str] = &["TOR", "VAN"];
pub const CRYPTO_EXCHANGE: &str = "CCC";

pub fn is_supported_exchange(code: &str) -> bool {
    US_EXCHANGES.contains(&code) || CANADIAN_EXCHANGES.contains(&code) || code == CRYPTO_EXCHANGE
}

/// Delay applied by the free feed when the source does not say it explicitly.
/// TSX and TSX Venture quotes are typically delayed by 15 minutes.
pub fn known_delay_minutes(code: &str) -> Option<u32> {
    if CANADIAN_EXCHANGES.contains(&code) {
        Some(15)
    } else {
        None
    }
}

pub fn exchange_display_name(code: &str, fallback: Option<&str>) -> String {
    let name = match code {
        "NMS" | "NGM" | "NCM" | "NAS" => "NASDAQ",
        "NYQ" => "NYSE",
        "ASE" => "NYSE American",
        "PCX" => "NYSE Arca",
        "BTS" => "Cboe",
        "TOR" => "TSX",
        "VAN" => "TSXV",
        "CCC" => "Crypto",
        _ => return fallback.unwrap_or(code).to_string(),
    };
    name.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn periods() -> TradingPeriods {
        TradingPeriods {
            pre: Period { start: 100, end: 200 },
            regular: Period { start: 200, end: 500 },
            post: Period { start: 500, end: 600 },
        }
    }

    #[test]
    fn states_follow_periods() {
        let p = periods();
        assert_eq!(market_state(AssetKind::Stock, Some(&p), 50), MarketState::Closed);
        assert_eq!(market_state(AssetKind::Stock, Some(&p), 150), MarketState::Pre);
        assert_eq!(market_state(AssetKind::Stock, Some(&p), 200), MarketState::Open);
        assert_eq!(market_state(AssetKind::Etf, Some(&p), 499), MarketState::Open);
        assert_eq!(market_state(AssetKind::Stock, Some(&p), 550), MarketState::Post);
        assert_eq!(market_state(AssetKind::Stock, Some(&p), 600), MarketState::Closed);
        assert_eq!(market_state(AssetKind::Stock, None, 300), MarketState::Closed);
    }

    #[test]
    fn crypto_is_always_open() {
        assert_eq!(market_state(AssetKind::Crypto, None, 0), MarketState::Always);
    }

    #[test]
    fn empty_periods_are_ignored() {
        let p = TradingPeriods {
            pre: Period { start: 100, end: 100 },
            regular: Period { start: 100, end: 400 },
            post: Period { start: 400, end: 400 },
        };
        assert_eq!(market_state(AssetKind::Stock, Some(&p), 100), MarketState::Open);
    }

    #[test]
    fn exchanges() {
        assert!(is_supported_exchange("NMS"));
        assert!(is_supported_exchange("TOR"));
        assert!(is_supported_exchange("CCC"));
        assert!(!is_supported_exchange("NEO"));
        assert!(!is_supported_exchange("CME"));
        assert_eq!(known_delay_minutes("TOR"), Some(15));
        assert_eq!(known_delay_minutes("NMS"), None);
        assert_eq!(exchange_display_name("NYQ", None), "NYSE");
        assert_eq!(exchange_display_name("XYZ", Some("Other")), "Other");
    }
}
