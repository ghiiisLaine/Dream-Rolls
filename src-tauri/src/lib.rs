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
        .invoke_handler(tauri::generate_handler![api_request])
        .run(tauri::generate_context!())
        .expect("error while running Dream Rolls POS & Ledger");
}
