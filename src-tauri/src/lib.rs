mod db;
mod excel;
mod models;
mod router;

use serde_json::Value;
use tauri::{Manager, State};

use crate::db::DbState;
use crate::models::ApiResponse;

#[tauri::command]
fn api_request(
    state: State<'_, DbState>,
    method: String,
    path: String,
    body: Option<Value>,
) -> ApiResponse {
    router::dispatch(&state, &method, &path, body)
}

#[tauri::command]
fn save_export_file(
    app: tauri::AppHandle,
    filename: String,
    content_base64: String,
) -> Result<String, String> {
    use base64::Engine;
    let safe_name: String = filename
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(content_base64)
        .map_err(|e| format!("Invalid export data: {e}"))?;

    let candidates = [
        app.path().download_dir().ok(),
        app.path().document_dir().ok(),
        app.path().app_data_dir().ok(),
    ];

    let mut last_err = String::from("No writable export folder found");
    for dir in candidates.into_iter().flatten() {
        if std::fs::create_dir_all(&dir).is_ok() {
            let full_path = dir.join(&safe_name);
            match std::fs::write(&full_path, &bytes) {
                Ok(()) => return Ok(full_path.to_string_lossy().into_owned()),
                Err(e) => last_err = format!("Failed to write {}: {e}", full_path.display()),
            }
        }
    }
    Err(last_err)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Failed to resolve app data directory: {e}"))?;
            std::fs::create_dir_all(&data_dir)
                .map_err(|e| format!("Failed to create app data directory: {e}"))?;
            let db_path = data_dir.join("dreamrolls.db");
            let state = db::init_db(&db_path)?;
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![api_request, save_export_file])
        .run(tauri::generate_context!())
        .expect("error while running Dream Rolls POS & Ledger");
}
