//! Google OAuth (installed-app loopback flow with PKCE) and Calendar API access.
//!
//! The OAuth client is the JSON file Google Cloud Console lets you download for a
//! "Desktop app" OAuth client. It is embedded at build time from the gitignored
//! `src-tauri/google_oauth_client.json`, and a copy in the app config directory
//! overrides it. Tokens are stored in the app config directory in
//! `google_token.json`. Neither leaves the Rust side of the app.

use std::{fs, path::PathBuf, time::Duration};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::Mutex,
};

const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
const EVENTS_URL: &str = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const SCOPE: &str = "https://www.googleapis.com/auth/calendar.events.readonly";
/// For signing in to a Pomodorable account: who you are, nothing else.
const ACCOUNT_SCOPE: &str = "openid email profile";

pub const CLIENT_FILE: &str = "google_oauth_client.json";
const TOKEN_FILE: &str = "google_token.json";

/// Serializes token reads/writes between the poller and the connect/disconnect commands.
#[derive(Default)]
pub struct GoogleState {
    pub lock: Mutex<()>,
}

#[derive(Deserialize)]
struct ClientFile {
    installed: ClientConfig,
}

#[derive(Deserialize, Clone)]
struct ClientConfig {
    client_id: String,
    client_secret: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct StoredToken {
    access_token: String,
    refresh_token: String,
    expires_at: DateTime<Utc>,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: i64,
    refresh_token: Option<String>,
    /// Present when the "openid" scope was asked for.
    id_token: Option<String>,
}

#[derive(Deserialize)]
struct EventsResponse {
    #[serde(default)]
    items: Vec<ApiEvent>,
}

#[derive(Deserialize)]
struct ApiEvent {
    id: String,
    status: Option<String>,
    summary: Option<String>,
    description: Option<String>,
    start: Option<ApiEventTime>,
    end: Option<ApiEventTime>,
    #[serde(rename = "htmlLink")]
    html_link: Option<String>,
    #[serde(default)]
    attendees: Vec<ApiAttendee>,
}

#[derive(Deserialize)]
struct ApiEventTime {
    #[serde(rename = "dateTime")]
    date_time: Option<DateTime<Utc>>,
}

#[derive(Deserialize)]
struct ApiAttendee {
    #[serde(rename = "self", default)]
    is_self: bool,
    #[serde(rename = "responseStatus")]
    response_status: Option<String>,
}

/// A timed calendar event the user hasn't declined.
pub struct CalendarEvent {
    pub id: String,
    pub summary: String,
    /// The event's description as plain text ("" if none).
    pub notes: String,
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    /// The event's page in Google Calendar.
    pub url: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleStatus {
    /// Whether google_oauth_client.json is present and valid.
    pub configured: bool,
    pub connected: bool,
    /// Where the OAuth client file should go, for the setup hint in the UI.
    pub client_file_path: String,
}

fn config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// The OAuth client embedded at build time from `src-tauri/google_oauth_client.json`
/// (empty if that file was missing when the app was built).
const BUNDLED_CLIENT: &str = include_str!(concat!(env!("OUT_DIR"), "/google_oauth_client.json"));

/// Loads the OAuth client: a file in the app config directory overrides the one
/// embedded at build time.
fn load_client(app: &AppHandle) -> Result<ClientConfig, String> {
    let path = config_dir(app)?.join(CLIENT_FILE);
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(_) if !BUNDLED_CLIENT.trim().is_empty() => BUNDLED_CLIENT.to_string(),
        Err(_) => {
            return Err(format!(
                "No Google OAuth client: build with src-tauri/{CLIENT_FILE} or save it at {}",
                path.display()
            ))
        }
    };
    let file: ClientFile = serde_json::from_str(&text).map_err(|e| {
        format!("{CLIENT_FILE} is not a Desktop app OAuth client file: {e}")
    })?;
    Ok(file.installed)
}

fn load_token(app: &AppHandle) -> Option<StoredToken> {
    let path = config_dir(app).ok()?.join(TOKEN_FILE);
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

fn save_token(app: &AppHandle, token: &StoredToken) -> Result<(), String> {
    let path = config_dir(app)?.join(TOKEN_FILE);
    let json = serde_json::to_string(token).map_err(|e| e.to_string())?;
    fs::write(&path, json).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn delete_token(app: &AppHandle) -> Result<(), String> {
    let path = config_dir(app)?.join(TOKEN_FILE);
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

fn random_urlsafe(bytes: usize) -> Result<String, String> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|e| e.to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(buf))
}

fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .expect("failed to build HTTP client")
}

pub fn status(app: &AppHandle) -> GoogleStatus {
    let client_file_path = config_dir(app)
        .map(|d| d.join(CLIENT_FILE).display().to_string())
        .unwrap_or_default();
    GoogleStatus {
        configured: load_client(app).is_ok(),
        connected: load_token(app).is_some(),
        client_file_path,
    }
}

/// What a browser sign-in is for: it sets the scope and the page shown afterwards.
#[derive(Clone, Copy)]
enum Purpose {
    Calendar,
    Account,
}

/// Runs the browser sign-in and stores the resulting tokens.
pub async fn connect(app: &AppHandle) -> Result<(), String> {
    let response = authorize(app, Purpose::Calendar).await?;
    let refresh_token = response
        .refresh_token
        .ok_or("Google did not return a refresh token.")?;

    let state_lock = app.state::<GoogleState>();
    let _guard = state_lock.lock.lock().await;
    save_token(
        app,
        &StoredToken {
            access_token: response.access_token,
            refresh_token,
            expires_at: Utc::now() + chrono::Duration::seconds(response.expires_in),
        },
    )
}

/// Signs in with Google for a Pomodorable account and returns Google's ID token
/// (a short-lived proof of who you are), which the app trades for an account
/// session. Nothing is stored here: the account session is kept by the app.
pub async fn sign_in_id_token(app: &AppHandle) -> Result<String, String> {
    authorize(app, Purpose::Account)
        .await?
        .id_token
        .ok_or_else(|| "Google did not return an ID token.".to_string())
}

/// Opens Google's sign-in page in the browser and exchanges the result for tokens.
async fn authorize(app: &AppHandle, purpose: Purpose) -> Result<TokenResponse, String> {
    let client = load_client(app)?;

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}");

    let verifier = random_urlsafe(32)?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let state = random_urlsafe(16)?;

    let auth_url = url::Url::parse_with_params(
        AUTH_URL,
        [
            ("client_id", client.client_id.as_str()),
            ("redirect_uri", redirect_uri.as_str()),
            ("response_type", "code"),
            ("code_challenge", challenge.as_str()),
            ("code_challenge_method", "S256"),
            ("state", state.as_str()),
        ]
        .into_iter()
        .chain(match purpose {
            // A refresh token, to keep reading the calendar.
            Purpose::Calendar => [("scope", SCOPE), ("access_type", "offline"), ("prompt", "consent")],
            // Just an ID token; let the user pick which Google account.
            Purpose::Account => [("scope", ACCOUNT_SCOPE), ("access_type", "online"), ("prompt", "select_account")],
        }),
    )
    .map_err(|e| e.to_string())?;

    app.opener()
        .open_url(auth_url.as_str(), None::<&str>)
        .map_err(|e| e.to_string())?;

    let code = tokio::time::timeout(
        Duration::from_secs(300),
        wait_for_redirect(&listener, &state, purpose),
    )
    .await
    .map_err(|_| "Timed out waiting for Google sign-in.".to_string())??;

    http()
        .post(TOKEN_URL)
        .form(&[
            ("code", code.as_str()),
            ("client_id", client.client_id.as_str()),
            ("client_secret", client.client_secret.as_str()),
            ("redirect_uri", redirect_uri.as_str()),
            ("grant_type", "authorization_code"),
            ("code_verifier", verifier.as_str()),
        ])
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| format!("Token exchange failed: {e}"))?
        .json()
        .await
        .map_err(|e| e.to_string())
}

/// Accepts loopback connections until one carries the OAuth redirect, and returns its code.
async fn wait_for_redirect(
    listener: &TcpListener,
    expected_state: &str,
    purpose: Purpose,
) -> Result<String, String> {
    loop {
        let (mut stream, _) = listener.accept().await.map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; 8192];
        let n = stream.read(&mut buf).await.map_err(|e| e.to_string())?;
        let request = String::from_utf8_lossy(&buf[..n]);

        // "GET /?code=...&state=... HTTP/1.1"
        let Some(target) = request.lines().next().and_then(|l| l.split_whitespace().nth(1)) else {
            continue;
        };
        let Ok(url) = url::Url::parse(&format!("http://localhost{target}")) else {
            continue;
        };
        let params: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        if !params.contains_key("code") && !params.contains_key("error") {
            // Something else, e.g. a favicon request.
            let _ = stream
                .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .await;
            continue;
        }

        let result = if params.get("state").map(String::as_str) != Some(expected_state) {
            Err("Sign-in response did not match the request.".to_string())
        } else if let Some(error) = params.get("error") {
            Err(format!("Google sign-in failed: {error}"))
        } else {
            Ok(params["code"].clone())
        };

        let message = match (purpose, result.is_ok()) {
            (Purpose::Calendar, true) => "Pomodorable is connected to Google Calendar. You can close this tab.",
            (Purpose::Calendar, false) => {
                "Pomodorable could not connect to Google Calendar. You can close this tab and try again."
            }
            (Purpose::Account, true) => "You're signed in to Pomodorable. You can close this tab.",
            (Purpose::Account, false) => "Pomodorable could not sign you in. You can close this tab and try again.",
        };
        let body = format!(
            "<!doctype html><meta charset=utf-8><title>Pomodorable</title>\
             <body style=\"font-family:system-ui;text-align:center;padding-top:4rem\"><p>{message}</p>"
        );
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = stream.write_all(response.as_bytes()).await;
        return result;
    }
}

/// Revokes the refresh token (best effort) and forgets it locally.
pub async fn disconnect(app: &AppHandle) -> Result<(), String> {
    let state_lock = app.state::<GoogleState>();
    let _guard = state_lock.lock.lock().await;
    if let Some(token) = load_token(app) {
        let _ = http()
            .post(REVOKE_URL)
            .form(&[("token", token.refresh_token.as_str())])
            .send()
            .await;
    }
    delete_token(app)
}

/// Returns a valid access token, refreshing it if needed. `Ok(None)` means not connected.
async fn access_token(app: &AppHandle) -> Result<Option<String>, String> {
    let state_lock = app.state::<GoogleState>();
    let _guard = state_lock.lock.lock().await;

    let Some(mut token) = load_token(app) else {
        return Ok(None);
    };
    if token.expires_at - chrono::Duration::seconds(60) > Utc::now() {
        return Ok(Some(token.access_token));
    }

    let client = load_client(app)?;
    let response = http()
        .post(TOKEN_URL)
        .form(&[
            ("client_id", client.client_id.as_str()),
            ("client_secret", client.client_secret.as_str()),
            ("refresh_token", token.refresh_token.as_str()),
            ("grant_type", "refresh_token"),
        ])
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if response.status() == reqwest::StatusCode::BAD_REQUEST
        || response.status() == reqwest::StatusCode::UNAUTHORIZED
    {
        // Refresh token revoked or expired: the user has to connect again.
        delete_token(app)?;
        return Ok(None);
    }
    let refreshed: TokenResponse = response
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    token.access_token = refreshed.access_token;
    token.expires_at = Utc::now() + chrono::Duration::seconds(refreshed.expires_in);
    if let Some(rt) = refreshed.refresh_token {
        token.refresh_token = rt;
    }
    save_token(app, &token)?;
    Ok(Some(token.access_token))
}

/// Timed, non-declined events on the primary calendar that are underway at
/// `from` or start by `to` (see [`is_current_or_upcoming`]).
/// `Ok(None)` means Google Calendar isn't connected.
pub async fn current_and_upcoming_events(
    app: &AppHandle,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Result<Option<Vec<CalendarEvent>>, String> {
    let Some(token) = access_token(app).await? else {
        return Ok(None);
    };

    // timeMin filters on event *end*, so events already underway come back too.
    let response: EventsResponse = http()
        .get(EVENTS_URL)
        .bearer_auth(token)
        .query(&[
            ("timeMin", from.to_rfc3339()),
            ("timeMax", to.to_rfc3339()),
            ("singleEvents", "true".into()),
            ("orderBy", "startTime".into()),
            ("maxResults", "50".into()),
        ])
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    let events = response
        .items
        .into_iter()
        .filter(|e| e.status.as_deref() != Some("cancelled"))
        .filter(|e| {
            !e.attendees
                .iter()
                .any(|a| a.is_self && a.response_status.as_deref() == Some("declined"))
        })
        .filter_map(|e| {
            let start = e.start?.date_time?; // all-day events have no dateTime
            let end = e.end.and_then(|t| t.date_time).unwrap_or(start);
            is_current_or_upcoming(start, end, from, to).then(|| CalendarEvent {
                id: e.id,
                summary: e.summary.unwrap_or_else(|| "(No title)".into()),
                notes: e
                    .description
                    .as_deref()
                    .map(crate::rich_text::description_to_notes)
                    .unwrap_or_default(),
                start,
                end,
                url: e.html_link,
            })
        })
        .collect();
    Ok(Some(events))
}

/// Whether an event starts by `to` and hasn't ended at `from`: upcoming, or
/// already underway. Events without a length (start == end) count until they start.
pub fn is_current_or_upcoming(
    start: DateTime<Utc>,
    end: DateTime<Utc>,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> bool {
    start <= to && (end > from || start > from)
}

/// What Google says about an event we created a task for.
pub enum EventLookup {
    /// The event exists; `cancelled` is true if it was deleted or cancelled.
    Found {
        summary: String,
        cancelled: bool,
        /// The event's page in Google Calendar.
        url: Option<String>,
    },
    /// Google no longer has the event at all.
    Gone,
}

/// Looks up one event on the primary calendar. `Ok(None)` means Google Calendar
/// isn't connected. Errors (network, auth, quota) are never reported as `Gone`.
pub async fn get_event(app: &AppHandle, event_id: &str) -> Result<Option<EventLookup>, String> {
    let Some(token) = access_token(app).await? else {
        return Ok(None);
    };

    let mut url = url::Url::parse(EVENTS_URL).map_err(|e| e.to_string())?;
    url.path_segments_mut()
        .map_err(|_| "invalid events URL".to_string())?
        .push(event_id);

    let response = http()
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if matches!(
        response.status(),
        reqwest::StatusCode::NOT_FOUND | reqwest::StatusCode::GONE
    ) {
        return Ok(Some(EventLookup::Gone));
    }
    let event: ApiEvent = response
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    Ok(Some(EventLookup::Found {
        summary: event.summary.unwrap_or_else(|| "(No title)".into()),
        cancelled: event.status.as_deref() == Some("cancelled"),
        url: event.html_link,
    }))
}
