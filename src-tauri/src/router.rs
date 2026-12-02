use serde::de::DeserializeOwned;
use serde_json::{json, Value};

use crate::db::{self, DbState};
use crate::excel;
use crate::models::*;

fn parse_body<T: DeserializeOwned>(body: Option<Value>) -> Result<T, DomainError> {
    let val = body.unwrap_or(Value::Object(serde_json::Map::new()));
    serde_json::from_value(val).map_err(|e| {
        DomainError::new(
            format!("Invalid request payload: {e}"),
            400,
            "VALIDATION_ERROR",
        )
    })
}

fn extract_query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        let mut parts = pair.splitn(2, '=');
        if parts.next() == Some(key) {
            if let Some(raw) = parts.next() {
                return Some(url_decode(raw));
            }
        }
    }
    None
}

fn url_decode(input: &str) -> String {
    let mut out = Vec::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(byte) = u8::from_str_radix(hex_str, 16) {
                    out.push(byte);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn dispatch(state: &DbState, method: &str, full_path: &str, body: Option<Value>) -> ApiResponse {
    let (path, query) = match full_path.split_once('?') {
        Some((p, q)) => (p, q),
        None => (full_path, ""),
    };

    let result = match (method.to_uppercase().as_str(), path) {
        ("GET", "/api/snapshot") => {
            let conn = state.conn.lock().unwrap();
            db::get_store_snapshot(&conn).map(|s| ApiResponse::json(200, json!(s)))
        }

        ("GET", p) if p.starts_with("/api/customers/") => {
            let mobile = url_decode(p.trim_start_matches("/api/customers/"));
            let conn = state.conn.lock().unwrap();
            db::lookup_customer(&conn, &mobile).map(|v| ApiResponse::json(200, v))
        }

        ("POST", "/api/pos/sales") => {
            parse_body::<PosSalePayload>(body).and_then(|payload| {
                let mut conn = state.conn.lock().unwrap();
                let mut res = db::execute_pos_sale(&mut conn, payload)?;
                let snap = db::get_store_snapshot(&conn)?;
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("snapshot".to_string(), json!(snap));
                }
                Ok(ApiResponse::json(201, res))
            })
        }

        ("POST", "/api/preorders") => {
            parse_body::<PreOrderCreatePayload>(body).and_then(|payload| {
                let mut conn = state.conn.lock().unwrap();
                let mut res = db::create_preorder(&mut conn, payload)?;
                let snap = db::get_store_snapshot(&conn)?;
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("snapshot".to_string(), json!(snap));
                }
                Ok(ApiResponse::json(201, res))
            })
        }

        ("POST", p) if p.starts_with("/api/preorders/") && p.ends_with("/pickup") => {
            let id = p
                .trim_start_matches("/api/preorders/")
                .trim_end_matches("/pickup");
            parse_body::<PickupCompletePayload>(body).and_then(|payload| {
                let mut conn = state.conn.lock().unwrap();
                let mut res = db::complete_preorder_pickup(&mut conn, id, payload)?;
                let snap = db::get_store_snapshot(&conn)?;
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("snapshot".to_string(), json!(snap));
                }
                Ok(ApiResponse::json(200, res))
            })
        }

        ("POST", "/api/batches") => {
            parse_body::<BatchCreateInput>(body).and_then(|input| {
                let mut conn = state.conn.lock().unwrap();
                let mut res = db::create_production_batch(&mut conn, input)?;
                let snap = db::get_store_snapshot(&conn)?;
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("snapshot".to_string(), json!(snap));
                }
                Ok(ApiResponse::json(201, res))
            })
        }

        ("POST", "/api/batches/kitchen-run") => {
            parse_body::<KitchenBatchRunInput>(body).and_then(|input| {
                let mut conn = state.conn.lock().unwrap();
                let mut res = db::create_kitchen_batch_run(&mut conn, input)?;
                let snap = db::get_store_snapshot(&conn)?;
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("snapshot".to_string(), json!(snap));
                }
                Ok(ApiResponse::json(201, res))
            })
        }

        ("POST", p) if p.starts_with("/api/batches/") && p.ends_with("/reallocate") => {
            let id = p
                .trim_start_matches("/api/batches/")
                .trim_end_matches("/reallocate");
            parse_body::<BatchReallocateInput>(body).and_then(|input| {
                let mut conn = state.conn.lock().unwrap();
                let mut res = db::reallocate_batch_pool(&mut conn, id, input)?;
                let snap = db::get_store_snapshot(&conn)?;
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("snapshot".to_string(), json!(snap));
                }
                Ok(ApiResponse::json(200, res))
            })
        }

        ("POST", p) if p.starts_with("/api/batches/") && p.ends_with("/dispose") => {
            let id = p
                .trim_start_matches("/api/batches/")
                .trim_end_matches("/dispose");
            parse_body::<BatchDisposeInput>(body).and_then(|input| {
                let mut conn = state.conn.lock().unwrap();
                let mut res = db::dispose_batch_spoilage(&mut conn, id, input)?;
                let snap = db::get_store_snapshot(&conn)?;
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("snapshot".to_string(), json!(snap));
                }
                Ok(ApiResponse::json(200, res))
            })
        }

        ("POST", "/api/inventory/reallocate-sku") => {
            parse_body::<SkuReallocateInput>(body).and_then(|input| {
                let mut conn = state.conn.lock().unwrap();
                let mut res = db::reallocate_sku_online_to_walkin(
                    &mut conn,
                    &input.product_id,
                    input.quantity,
                )?;
                let snap = db::get_store_snapshot(&conn)?;
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("snapshot".to_string(), json!(snap));
                }
                Ok(ApiResponse::json(200, res))
            })
        }

        ("POST", "/api/products") => {
            parse_body::<CustomProductInput>(body).and_then(|input| {
                let mut conn = state.conn.lock().unwrap();
                let mut res = db::create_custom_product(&mut conn, input)?;
                let snap = db::get_store_snapshot(&conn)?;
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("snapshot".to_string(), json!(snap));
                }
                Ok(ApiResponse::json(201, res))
            })
        }

        ("PUT", p) if p.starts_with("/api/products/") => {
            let id = url_decode(p.trim_start_matches("/api/products/"));
            parse_body::<UpdateProductInput>(body).and_then(|input| {
                let mut conn = state.conn.lock().unwrap();
                let mut res = db::update_product(&mut conn, &id, input)?;
                let snap = db::get_store_snapshot(&conn)?;
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("snapshot".to_string(), json!(snap));
                }
                Ok(ApiResponse::json(200, res))
            })
        }

        ("DELETE", p) if p.starts_with("/api/products/") => {
            let id = url_decode(p.trim_start_matches("/api/products/"));
            let mut conn = state.conn.lock().unwrap();
            db::delete_product(&mut conn, &id).and_then(|mut res| {
                let snap = db::get_store_snapshot(&conn)?;
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("snapshot".to_string(), json!(snap));
                }
                Ok(ApiResponse::json(200, res))
            })
        }

        ("POST", "/api/sync/simulate-depletion") => {
            parse_body::<SimulateDepletionInput>(body).and_then(|input| {
                let mut conn = state.conn.lock().unwrap();
                let mut res = db::simulate_terminal2_sale(&mut conn, &input.product_id)?;
                let snap = db::get_store_snapshot(&conn)?;
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("snapshot".to_string(), json!(snap));
                }
                Ok(ApiResponse::json(200, res))
            })
        }

        ("GET", "/api/backup/export") => {
            let operator = extract_query_param(query, "operator")
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "Counter Terminal".to_string());
            let conn = state.conn.lock().unwrap();
            db::export_full_database_backup(&conn, &operator)
                .map(|bundle| ApiResponse::json(200, json!(bundle)))
        }

        ("POST", "/api/backup/import") => {
            parse_body::<FullBackupBundle>(body).and_then(|bundle| {
                let mut conn = state.conn.lock().unwrap();
                let restored_counts = db::import_full_database_backup(&mut conn, bundle)?;
                let snap = db::get_store_snapshot(&conn)?;
                Ok(ApiResponse::json(
                    200,
                    json!({
                        "ok": true,
                        "restoredCounts": restored_counts,
                        "snapshot": snap
                    }),
                ))
            })
        }

        ("POST", "/api/store/reset") => {
            let mut conn = state.conn.lock().unwrap();
            db::reset_store_transactions(&mut conn).and_then(|_| {
                let snap = db::get_store_snapshot(&conn)?;
                Ok(ApiResponse::json(200, json!({ "ok": true, "snapshot": snap })))
            })
        }

        ("POST", "/api/export/excel") => {
            let input = parse_body::<ExcelExportInput>(body).unwrap_or_default();
            let conn = state.conn.lock().unwrap();
            let snap = db::get_store_snapshot(&conn);
            snap.and_then(|s| {
                let charts = input.charts.unwrap_or_default();
                let bytes = excel::generate_excel_workbook(&s, &charts)?;
                Ok(ApiResponse::binary(
                    200,
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    &bytes,
                ))
            })
        }

        _ => Err(DomainError::new(
            format!("Unknown API route: {method} {path}"),
            404,
            "NOT_FOUND",
        )),
    };

    match result {
        Ok(resp) => resp,
        Err(err) => ApiResponse::error(err),
    }
}
