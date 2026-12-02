use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComboComponent {
    pub combo_product_id: String,
    pub component_product_id: String,
    pub required_qty: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Product {
    pub id: String,
    pub sku: String,
    pub name: String,
    pub category: String,
    pub retail_price_centavos: i64,
    pub unit_cost_centavos: i64,
    pub default_shelf_life_hours: i64,
    pub image_url: Option<String>,
    pub visual_key: String,
    pub accent_color: String,
    pub is_active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub components: Option<Vec<ComboComponent>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductionBatch {
    pub id: String,
    pub batch_code: String,
    pub product_id: String,
    pub prepared_at: String,
    pub expires_at: String,
    pub initial_quantity: i64,
    pub walk_in_allocated: i64,
    pub online_allocated: i64,
    pub walk_in_remaining: i64,
    pub online_remaining: i64,
    pub spoiled_quantity: i64,
    pub unit_cost_centavos: i64,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Customer {
    pub id: String,
    pub mobile: String,
    pub name: String,
    pub stamp_count: i64,
    pub lifetime_rolls: i64,
    pub free_rolls_redeemed: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderLineItem {
    pub product_id: String,
    pub sku: String,
    pub name: String,
    pub quantity: i64,
    pub unit_price_centavos: i64,
    pub line_total_centavos: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_free_loyalty: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreOrder {
    pub id: String,
    pub qr_code: String,
    pub customer_name: String,
    pub customer_mobile: String,
    pub channel: String,
    pub payment_provider: String,
    pub payment_reference: String,
    pub total_centavos: i64,
    pub total_cost_centavos: i64,
    pub items: Vec<OrderLineItem>,
    pub status: String,
    pub unearned_journal_id: String,
    pub clearing_journal_id: Option<String>,
    pub created_at: String,
    pub picked_up_at: Option<String>,
    pub pickup_window: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub code: String,
    pub name: String,
    #[serde(rename = "type")]
    pub account_type: String,
    pub normal_balance: String,
    pub debit_total_centavos: i64,
    pub credit_total_centavos: i64,
    pub balance_centavos: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalLine {
    pub id: String,
    pub journal_entry_id: String,
    pub account_code: String,
    pub account_name: String,
    pub debit_centavos: i64,
    pub credit_centavos: i64,
    pub memo: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    pub id: String,
    pub entry_number: String,
    pub event_type: String,
    pub reference_code: String,
    pub description: String,
    pub operator_name: String,
    pub idempotency_key: String,
    pub created_at: String,
    pub lines: Vec<JournalLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrialBalance {
    pub total_debits_centavos: i64,
    pub total_credits_centavos: i64,
    pub variance_centavos: i64,
    pub is_balanced: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreSnapshot {
    pub products: Vec<Product>,
    pub batches: Vec<ProductionBatch>,
    pub customers: Vec<Customer>,
    pub preorders: Vec<PreOrder>,
    pub accounts: Vec<Account>,
    pub journals: Vec<JournalEntry>,
    pub trial_balance: TrialBalance,
    pub server_time: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StockConflictDetail {
    pub product_id: String,
    pub sku: String,
    pub name: String,
    pub requested_qty: i64,
    pub available_walk_in: i64,
    pub available_online: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemQty {
    pub product_id: String,
    pub quantity: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PosSalePayload {
    pub idempotency_key: String,
    pub items: Vec<ItemQty>,
    pub payment_method: String,
    pub payment_reference: Option<String>,
    pub customer_mobile: Option<String>,
    pub customer_name: Option<String>,
    pub redeem_free_roll_product_id: Option<String>,
    #[serde(default = "default_counter_operator")]
    pub operator_name: String,
}

fn default_counter_operator() -> String {
    "Counter Terminal 1".to_string()
}

fn default_social_operator() -> String {
    "Social Orders Desk".to_string()
}

fn default_kitchen_operator() -> String {
    "Kitchen Lead".to_string()
}

fn default_pool_all() -> String {
    "all".to_string()
}

fn default_shelf_life() -> i64 {
    18
}

fn default_accent() -> String {
    "#9E1B24".to_string()
}

fn default_run_label() -> String {
    "Kitchen Production Run".to_string()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreOrderCreatePayload {
    pub idempotency_key: String,
    pub customer_name: String,
    pub customer_mobile: String,
    pub channel: String,
    pub payment_provider: String,
    pub payment_reference: String,
    pub pickup_window: String,
    pub items: Vec<ItemQty>,
    #[serde(default = "default_social_operator")]
    pub operator_name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickupCompletePayload {
    pub idempotency_key: String,
    #[serde(default)]
    pub verified_reference: String,
    #[serde(default = "default_counter_operator")]
    pub operator_name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchCreateInput {
    pub product_id: String,
    pub walk_in_allocated: i64,
    pub online_allocated: i64,
    pub shelf_life_hours: i64,
    pub unit_cost_centavos: Option<i64>,
    pub notes: Option<String>,
    #[serde(default = "default_kitchen_operator")]
    pub operator_name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchReallocateInput {
    pub direction: String,
    pub quantity: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkuReallocateInput {
    pub product_id: String,
    pub quantity: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchDisposeInput {
    #[serde(default = "default_pool_all")]
    pub pool: String,
    pub reason: String,
    #[serde(default = "default_kitchen_operator")]
    pub operator_name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomProductComponentInput {
    pub component_product_id: String,
    pub required_qty: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomProductInput {
    pub sku: String,
    pub name: String,
    pub category: String,
    pub retail_price_centavos: i64,
    pub unit_cost_centavos: i64,
    #[serde(default = "default_shelf_life")]
    pub default_shelf_life_hours: i64,
    #[serde(default = "default_accent")]
    pub accent_color: String,
    pub image_url: Option<String>,
    pub components: Option<Vec<CustomProductComponentInput>>,
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProductInput {
    pub name: Option<String>,
    pub retail_price_centavos: Option<i64>,
    pub unit_cost_centavos: Option<i64>,
    pub default_shelf_life_hours: Option<i64>,
    pub accent_color: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub image_url: Option<Option<String>>,
    pub components: Option<Vec<CustomProductComponentInput>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulateDepletionInput {
    pub product_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KitchenBatchEntryInput {
    pub product_id: String,
    pub walk_in_allocated: i64,
    pub online_allocated: i64,
    #[serde(default = "default_shelf_life")]
    pub shelf_life_hours: i64,
    pub unit_cost_centavos: Option<i64>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KitchenBatchRunInput {
    #[serde(default = "default_run_label")]
    pub run_label: String,
    #[serde(default = "default_kitchen_operator")]
    pub operator_name: String,
    pub entries: Vec<KitchenBatchEntryInput>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartPngBundle {
    pub inventory_png: Option<String>,
    pub financial_png: Option<String>,
    pub shelf_life_png: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExcelExportInput {
    pub charts: Option<ChartPngBundle>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupIntegrity {
    pub total_debits_centavos: i64,
    pub total_credits_centavos: i64,
    pub is_balanced: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupTables {
    pub accounts: Vec<Value>,
    pub products: Vec<Value>,
    #[serde(default)]
    pub combo_components: Vec<Value>,
    #[serde(default)]
    pub production_batches: Vec<Value>,
    #[serde(default)]
    pub customers: Vec<Value>,
    #[serde(default)]
    pub journal_entries: Vec<Value>,
    #[serde(default)]
    pub journal_lines: Vec<Value>,
    #[serde(default)]
    pub loyalty_events: Vec<Value>,
    #[serde(default)]
    pub preorders: Vec<Value>,
    #[serde(default)]
    pub idempotency_receipts: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FullBackupBundle {
    pub schema_version: String,
    pub exported_at: String,
    #[serde(default)]
    pub store_name: String,
    #[serde(default)]
    pub exported_by: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub integrity: Option<BackupIntegrity>,
    pub tables: BackupTables,
}

#[derive(Debug, Clone)]
pub struct DomainError {
    pub message: String,
    pub status_code: u16,
    pub code: String,
    pub details: Option<Value>,
}

impl DomainError {
    pub fn new(message: impl Into<String>, status_code: u16, code: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            status_code,
            code: code.into(),
            details: None,
        }
    }

    pub fn with_details(
        message: impl Into<String>,
        status_code: u16,
        code: impl Into<String>,
        details: Value,
    ) -> Self {
        Self {
            message: message.into(),
            status_code,
            code: code.into(),
            details: Some(details),
        }
    }
}

impl From<rusqlite::Error> for DomainError {
    fn from(err: rusqlite::Error) -> Self {
        DomainError::new(format!("Database error: {err}"), 500, "INTERNAL_ERROR")
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiResponse {
    pub status: u16,
    pub content_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body_json: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body_base64: Option<String>,
}

impl ApiResponse {
    pub fn json(status: u16, value: Value) -> Self {
        Self {
            status,
            content_type: "application/json".to_string(),
            body_json: Some(value),
            body_base64: None,
        }
    }

    pub fn binary(status: u16, content_type: &str, bytes: &[u8]) -> Self {
        use base64::Engine;
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        Self {
            status,
            content_type: content_type.to_string(),
            body_json: None,
            body_base64: Some(encoded),
        }
    }

    pub fn error(err: DomainError) -> Self {
        let mut map = serde_json::Map::new();
        map.insert("error".to_string(), Value::String(err.message));
        map.insert("code".to_string(), Value::String(err.code));
        if let Some(details) = err.details {
            map.insert("details".to_string(), details);
        }
        Self::json(err.status_code, Value::Object(map))
    }
}
