//! Price alerts. A rule fires once when its condition becomes true, then re-arms
//! only after the condition is false again (hysteresis), so no burst of toasts.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum AlertKind {
    PriceAbove,
    PriceBelow,
    ChangeAbove,
    ChangeBelow,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AlertRule {
    pub id: u64,
    pub kind: AlertKind,
    pub value: f64,
    #[serde(default = "default_armed")]
    pub armed: bool,
}

fn default_armed() -> bool {
    true
}

pub fn condition_met(rule: &AlertRule, price: f64, change_percent: f64) -> bool {
    match rule.kind {
        AlertKind::PriceAbove => price >= rule.value,
        AlertKind::PriceBelow => price <= rule.value,
        AlertKind::ChangeAbove => change_percent >= rule.value,
        AlertKind::ChangeBelow => change_percent <= rule.value,
    }
}

/// Updates the armed state of every rule and returns the rules that just fired.
pub fn evaluate(rules: &mut [AlertRule], price: f64, change_percent: f64) -> Vec<AlertRule> {
    let mut fired = Vec::new();
    for rule in rules.iter_mut() {
        let met = condition_met(rule, price, change_percent);
        if met && rule.armed {
            rule.armed = false;
            fired.push(rule.clone());
        } else if !met && !rule.armed {
            rule.armed = true;
        }
    }
    fired
}

pub fn describe(rule: &AlertRule, currency: &str, decimals: usize) -> String {
    match rule.kind {
        AlertKind::PriceAbove => format!("Price at or above {:.*} {currency}", decimals, rule.value),
        AlertKind::PriceBelow => format!("Price at or below {:.*} {currency}", decimals, rule.value),
        AlertKind::ChangeAbove => format!("Day change at or above {:+.2}%", rule.value),
        AlertKind::ChangeBelow => format!("Day change at or below {:+.2}%", rule.value),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(kind: AlertKind, value: f64) -> AlertRule {
        AlertRule { id: 1, kind, value, armed: true }
    }

    #[test]
    fn fires_once_then_rearms_after_crossing_back() {
        let mut rules = vec![rule(AlertKind::PriceAbove, 100.0)];
        assert!(evaluate(&mut rules, 99.0, 0.0).is_empty());
        assert_eq!(evaluate(&mut rules, 101.0, 0.0).len(), 1);
        assert!(evaluate(&mut rules, 102.0, 0.0).is_empty(), "no repeat while above");
        assert!(evaluate(&mut rules, 99.5, 0.0).is_empty());
        assert!(rules[0].armed);
        assert_eq!(evaluate(&mut rules, 100.0, 0.0).len(), 1);
    }

    #[test]
    fn below_and_change_rules() {
        let mut rules = vec![
            rule(AlertKind::PriceBelow, 50.0),
            rule(AlertKind::ChangeAbove, 5.0),
            rule(AlertKind::ChangeBelow, -3.0),
        ];
        let fired = evaluate(&mut rules, 49.0, 6.0);
        assert_eq!(fired.len(), 2);
        let fired = evaluate(&mut rules, 49.0, -4.0);
        assert_eq!(fired.len(), 1);
        assert_eq!(fired[0].kind, AlertKind::ChangeBelow);
    }

    #[test]
    fn descriptions() {
        assert_eq!(describe(&rule(AlertKind::PriceAbove, 200.0), "USD", 2), "Price at or above 200.00 USD");
        assert_eq!(describe(&rule(AlertKind::ChangeBelow, -3.0), "USD", 2), "Day change at or below -3.00%");
        assert_eq!(describe(&rule(AlertKind::ChangeAbove, 5.0), "CAD", 2), "Day change at or above +5.00%");
    }
}
