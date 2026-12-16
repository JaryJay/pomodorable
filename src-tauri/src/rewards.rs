//! XP, levels and coins. XP comes only from finished pomodoros (never from
//! completing tasks) and is always worked out from the pomodoro history, so it
//! can't drift and moves with the history when it syncs. Coins are XP earned
//! minus what's been spent in the shop; purchases are kept in purchases.json.

use std::{fs, path::PathBuf};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::history::{self, HistoryEntry};

const PURCHASES_FILE: &str = "purchases.json";
/// Most XP one pomodoro can earn, so a forgotten overtime timer can't farm it.
pub const MAX_XP_PER_POMODORO: i64 = 180;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Purchase {
    pub item_id: String,
    pub price: i64,
    pub purchased_at: DateTime<Utc>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Wallet {
    /// All XP ever earned. Never goes down.
    pub xp: i64,
    pub level: i64,
    /// Total XP at which the current level started, and at which the next one starts.
    pub level_start_xp: i64,
    pub next_level_xp: i64,
    /// XP earned minus coins spent.
    pub coins: i64,
    /// Ids of items bought in the shop.
    pub owned: Vec<String>,
}

/// 1 XP per focused minute (overtime included), up to the cap.
pub fn xp_for(entry: &HistoryEntry) -> i64 {
    (entry.duration_ms / 60_000).clamp(0, MAX_XP_PER_POMODORO)
}

/// Total XP needed to reach `level` (level 1 needs none): 100, 300, 600, … apart
/// by 100 more each level, i.e. 50·n·(n+1) for reaching level n+1.
pub fn xp_to_reach(level: i64) -> i64 {
    let n = (level - 1).max(0);
    50 * n * (n + 1)
}

pub fn level_for(xp: i64) -> i64 {
    let mut level = 1;
    while xp >= xp_to_reach(level + 1) {
        level += 1;
    }
    level
}

fn wallet_from(history: &[HistoryEntry], purchases: &[Purchase]) -> Wallet {
    let xp: i64 = history.iter().map(xp_for).sum();
    let level = level_for(xp);
    let spent: i64 = purchases.iter().map(|p| p.price).sum();
    Wallet {
        xp,
        level,
        level_start_xp: xp_to_reach(level),
        next_level_xp: xp_to_reach(level + 1),
        coins: xp - spent,
        owned: purchases.iter().map(|p| p.item_id.clone()).collect(),
    }
}

fn purchases_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    fs::create_dir_all(&dir).ok()?;
    Some(dir.join(PURCHASES_FILE))
}

fn load_purchases(app: &AppHandle) -> Vec<Purchase> {
    purchases_path(app)
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

#[tauri::command]
pub fn get_wallet(app: AppHandle) -> Wallet {
    wallet_from(&history::get_history(app.clone()), &load_purchases(&app))
}

/// Replaces the purchases with the account's (signed in, the account decides
/// what's owned). Returns the new wallet.
#[tauri::command]
pub fn set_purchases(app: AppHandle, purchases: Vec<Purchase>) -> Result<Wallet, String> {
    save_purchases(&app, &purchases)?;
    let wallet = wallet_from(&history::get_history(app.clone()), &purchases);
    // Tell the frontend, which shows the wallet.
    let _ = app.emit("wallet-changed", &wallet);
    Ok(wallet)
}

#[tauri::command]
pub fn get_purchases(app: AppHandle) -> Vec<Purchase> {
    load_purchases(&app)
}

fn save_purchases(app: &AppHandle, purchases: &[Purchase]) -> Result<(), String> {
    let path = purchases_path(app).ok_or("No place to save purchases")?;
    let json = serde_json::to_string_pretty(purchases).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

/// Buys an item if it isn't owned yet and there are enough coins.
#[tauri::command]
pub fn buy_item(app: AppHandle, item_id: String, price: i64) -> Result<Wallet, String> {
    if price < 0 {
        return Err("Invalid price".into());
    }
    let mut purchases = load_purchases(&app);
    let wallet = wallet_from(&history::get_history(app.clone()), &purchases);
    if wallet.owned.contains(&item_id) {
        return Err("You already own this.".into());
    }
    if wallet.coins < price {
        return Err(format!("Not enough coins: {} more needed.", price - wallet.coins));
    }
    purchases.push(Purchase { item_id, price, purchased_at: Utc::now() });
    save_purchases(&app, &purchases)?;
    Ok(wallet_from(&history::get_history(app), &purchases))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pomodoro(minutes: f64) -> HistoryEntry {
        HistoryEntry {
            id: None,
            started_at: None,
            completed_at: Utc::now(),
            duration_ms: (minutes * 60_000.0) as i64,
            overtime_ms: 0,
            task_id: None,
            task_name: None,
        }
    }

    #[test]
    fn xp_is_a_point_per_focused_minute_up_to_a_cap() {
        assert_eq!(xp_for(&pomodoro(25.0)), 25);
        assert_eq!(xp_for(&pomodoro(25.9)), 25, "whole minutes");
        assert_eq!(xp_for(&pomodoro(40.0)), 40, "overtime counts");
        assert_eq!(xp_for(&pomodoro(600.0)), MAX_XP_PER_POMODORO);
        assert_eq!(xp_for(&pomodoro(0.5)), 0);
    }

    #[test]
    fn levels_get_further_apart() {
        assert_eq!((xp_to_reach(1), xp_to_reach(2), xp_to_reach(3), xp_to_reach(4)), (0, 100, 300, 600));
        assert_eq!(level_for(0), 1);
        assert_eq!(level_for(99), 1);
        assert_eq!(level_for(100), 2);
        assert_eq!(level_for(299), 2);
        assert_eq!(level_for(600), 4);
    }

    #[test]
    fn coins_are_xp_minus_spending() {
        let history = vec![pomodoro(25.0); 10]; // 250 XP
        let purchases = vec![Purchase { item_id: "theme:rose".into(), price: 150, purchased_at: Utc::now() }];
        let wallet = wallet_from(&history, &purchases);
        assert_eq!(wallet.xp, 250, "spending never lowers XP");
        assert_eq!(wallet.level, 2);
        assert_eq!((wallet.level_start_xp, wallet.next_level_xp), (100, 300));
        assert_eq!(wallet.coins, 100);
        assert_eq!(wallet.owned, vec!["theme:rose".to_string()]);
    }
}
