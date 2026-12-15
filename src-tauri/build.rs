use std::{env, fs, path::Path};

fn main() {
    // Embed the Google OAuth client (gitignored, see google_oauth_client.json) if present.
    // Without it the app still builds; Google Calendar just shows as not set up.
    const CLIENT_FILE: &str = "google_oauth_client.json";
    println!("cargo:rerun-if-changed={CLIENT_FILE}");
    let contents = fs::read_to_string(CLIENT_FILE).unwrap_or_default();
    let out = Path::new(&env::var("OUT_DIR").unwrap()).join(CLIENT_FILE);
    fs::write(out, contents).expect("failed to write embedded OAuth client");

    tauri_build::build()
}
