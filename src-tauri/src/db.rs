use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use chrono::{Duration, SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Map, Value};
use uuid::Uuid;

use crate::models::*;

pub struct DbState {
    pub conn: Mutex<Connection>,
}

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn iso_offset_ms(offset_ms: i64) -> String {
    (Utc::now() + Duration::milliseconds(offset_ms)).to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn new_uuid() -> String {
    Uuid::new_v4().to_string()
}

fn is_valid_ph_mobile(mobile: &str) -> bool {
    let bytes = mobile.as_bytes();
    bytes.len() == 11
        && bytes[0] == b'0'
        && bytes[1] == b'9'
        && bytes.iter().all(|b| b.is_ascii_digit())
}

const IMMUTABILITY_TRIGGERS_SQL: &str = "
    CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_entries_upd
      BEFORE UPDATE ON journal_entries
      BEGIN
        SELECT RAISE(ABORT, 'Immutable Ledger: journal_entries cannot be updated.');
      END;

    CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_entries_del
      BEFORE DELETE ON journal_entries
      BEGIN
        SELECT RAISE(ABORT, 'Immutable Ledger: journal_entries cannot be deleted.');
      END;

    CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_lines_upd
      BEFORE UPDATE ON journal_lines
      BEGIN
        SELECT RAISE(ABORT, 'Immutable Ledger: journal_lines cannot be updated.');
      END;

    CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_lines_del
      BEFORE DELETE ON journal_lines
      BEGIN
        SELECT RAISE(ABORT, 'Immutable Ledger: journal_lines cannot be deleted.');
      END;
";

pub fn init_db(path: &Path) -> Result<DbState, String> {
    let mut conn = Connection::open(path).map_err(|e| format!("Failed to open SQLite DB: {e}"))?;
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")
        .map_err(|e| format!("Failed to configure SQLite pragmas: {e}"))?;
    init_schema(&conn).map_err(|e| format!("Failed to initialize schema: {}", e.message))?;
    seed_if_empty(&mut conn).map_err(|e| format!("Failed to seed DB: {}", e.message))?;
    Ok(DbState {
        conn: Mutex::new(conn),
    })
}

fn init_schema(conn: &Connection) -> Result<(), DomainError> {
    conn.execute_batch(&format!(
        "
        CREATE TABLE IF NOT EXISTS accounts (
          code TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('asset','liability','equity','revenue','expense')),
          normal_balance TEXT NOT NULL CHECK (normal_balance IN ('debit','credit'))
        );

        CREATE TABLE IF NOT EXISTS products (
          id TEXT PRIMARY KEY,
          sku TEXT UNIQUE NOT NULL,
          name TEXT NOT NULL,
          category TEXT NOT NULL CHECK (category IN ('single_roll','combo_box')),
          retail_price_centavos INTEGER NOT NULL CHECK (retail_price_centavos > 0),
          unit_cost_centavos INTEGER NOT NULL CHECK (unit_cost_centavos >= 0),
          default_shelf_life_hours INTEGER NOT NULL DEFAULT 24 CHECK (default_shelf_life_hours > 0),
          image_url TEXT,
          visual_key TEXT NOT NULL,
          accent_color TEXT NOT NULL DEFAULT '#9E1B24',
          is_active INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS combo_components (
          combo_product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
          component_product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
          required_qty INTEGER NOT NULL CHECK (required_qty > 0),
          PRIMARY KEY (combo_product_id, component_product_id)
        );

        CREATE TABLE IF NOT EXISTS production_batches (
          id TEXT PRIMARY KEY,
          batch_code TEXT UNIQUE NOT NULL,
          product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
          prepared_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          initial_quantity INTEGER NOT NULL CHECK (initial_quantity > 0),
          walk_in_allocated INTEGER NOT NULL CHECK (walk_in_allocated >= 0),
          online_allocated INTEGER NOT NULL CHECK (online_allocated >= 0),
          walk_in_remaining INTEGER NOT NULL CHECK (walk_in_remaining >= 0),
          online_remaining INTEGER NOT NULL CHECK (online_remaining >= 0),
          spoiled_quantity INTEGER NOT NULL DEFAULT 0 CHECK (spoiled_quantity >= 0),
          unit_cost_centavos INTEGER NOT NULL CHECK (unit_cost_centavos >= 0),
          notes TEXT,
          CHECK (walk_in_allocated + online_allocated = initial_quantity)
        );

        CREATE TABLE IF NOT EXISTS customers (
          id TEXT PRIMARY KEY,
          mobile TEXT UNIQUE NOT NULL,
          name TEXT NOT NULL,
          stamp_count INTEGER NOT NULL DEFAULT 0 CHECK (stamp_count >= 0),
          lifetime_rolls INTEGER NOT NULL DEFAULT 0,
          free_rolls_redeemed INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS journal_entries (
          id TEXT PRIMARY KEY,
          entry_number TEXT UNIQUE NOT NULL,
          event_type TEXT NOT NULL,
          reference_code TEXT NOT NULL,
          description TEXT NOT NULL,
          operator_name TEXT NOT NULL,
          idempotency_key TEXT UNIQUE NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS journal_lines (
          id TEXT PRIMARY KEY,
          journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
          account_code TEXT NOT NULL REFERENCES accounts(code) ON DELETE RESTRICT,
          debit_centavos INTEGER NOT NULL DEFAULT 0 CHECK (debit_centavos >= 0),
          credit_centavos INTEGER NOT NULL DEFAULT 0 CHECK (credit_centavos >= 0),
          memo TEXT NOT NULL,
          CHECK ((debit_centavos > 0 AND credit_centavos = 0) OR (credit_centavos > 0 AND debit_centavos = 0))
        );

        CREATE TABLE IF NOT EXISTS loyalty_events (
          id TEXT PRIMARY KEY,
          customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
          journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
          delta_stamps INTEGER NOT NULL,
          event_type TEXT NOT NULL CHECK (event_type IN ('earned','redeemed')),
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS preorders (
          id TEXT PRIMARY KEY,
          qr_code TEXT UNIQUE NOT NULL,
          customer_name TEXT NOT NULL,
          customer_mobile TEXT NOT NULL,
          channel TEXT NOT NULL CHECK (channel IN ('instagram_dm','facebook_dm','web_form')),
          payment_provider TEXT NOT NULL CHECK (payment_provider IN ('gcash','maya')),
          payment_reference TEXT NOT NULL,
          total_centavos INTEGER NOT NULL CHECK (total_centavos > 0),
          total_cost_centavos INTEGER NOT NULL CHECK (total_cost_centavos >= 0),
          items_json TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('prepaid_pending_pickup','completed')),
          unearned_journal_id TEXT NOT NULL REFERENCES journal_entries(id),
          clearing_journal_id TEXT REFERENCES journal_entries(id),
          created_at TEXT NOT NULL,
          picked_up_at TEXT,
          pickup_window TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS idempotency_receipts (
          idempotency_key TEXT PRIMARY KEY,
          response_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        {IMMUTABILITY_TRIGGERS_SQL}
        "
    ))?;
    Ok(())
}

struct RawJournalLine {
    account_code: String,
    debit_centavos: i64,
    credit_centavos: i64,
    memo: String,
}

fn write_balanced_journal(
    tx: &Transaction<'_>,
    event_type: &str,
    reference_code: &str,
    description: &str,
    operator_name: &str,
    idempotency_key: &str,
    lines: Vec<RawJournalLine>,
    created_at: Option<String>,
) -> Result<JournalEntry, DomainError> {
    if lines.len() < 2 {
        return Err(DomainError::new(
            "Double-entry journal requires at least two lines.",
            500,
            "LEDGER_INTEGRITY_ERROR",
        ));
    }

    let mut total_debits: i64 = 0;
    let mut total_credits: i64 = 0;
    for l in &lines {
        if l.debit_centavos < 0 || l.credit_centavos < 0 {
            return Err(DomainError::new(
                "Negative debit or credit is prohibited.",
                500,
                "LEDGER_INTEGRITY_ERROR",
            ));
        }
        if (l.debit_centavos > 0 && l.credit_centavos > 0)
            || (l.debit_centavos == 0 && l.credit_centavos == 0)
        {
            return Err(DomainError::new(
                "Each journal line must have strictly a positive debit OR credit.",
                500,
                "LEDGER_INTEGRITY_ERROR",
            ));
        }
        total_debits += l.debit_centavos;
        total_credits += l.credit_centavos;
    }

    if total_debits != total_credits || total_debits <= 0 {
        return Err(DomainError::new(
            format!(
                "Unbalanced double-entry journal aborted (Debits={total_debits}c, Credits={total_credits}c)."
            ),
            500,
            "LEDGER_UNBALANCED",
        ));
    }

    let cnt: i64 = tx.query_row("SELECT COUNT(*) FROM journal_entries", [], |r| r.get(0))?;
    let entry_id = new_uuid();
    let entry_number = format!("JE-2026-{:04}", cnt + 1);
    let created = created_at.unwrap_or_else(now_iso);

    tx.execute(
        "INSERT INTO journal_entries (id, entry_number, event_type, reference_code, description, operator_name, idempotency_key, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            entry_id,
            entry_number,
            event_type,
            reference_code,
            description,
            operator_name,
            idempotency_key,
            created
        ],
    )?;

    let mut acct_names = HashMap::new();
    {
        let mut stmt = tx.prepare("SELECT code, name FROM accounts")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows {
            let (code, name) = row?;
            acct_names.insert(code, name);
        }
    }

    let mut saved_lines = Vec::with_capacity(lines.len());
    for l in lines {
        let line_id = new_uuid();
        tx.execute(
            "INSERT INTO journal_lines (id, journal_entry_id, account_code, debit_centavos, credit_centavos, memo)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                line_id,
                entry_id,
                l.account_code,
                l.debit_centavos,
                l.credit_centavos,
                l.memo
            ],
        )?;
        let acct_name = acct_names
            .get(&l.account_code)
            .cloned()
            .unwrap_or_else(|| l.account_code.clone());
        saved_lines.push(JournalLine {
            id: line_id,
            journal_entry_id: entry_id.clone(),
            account_code: l.account_code,
            account_name: acct_name,
            debit_centavos: l.debit_centavos,
            credit_centavos: l.credit_centavos,
            memo: l.memo,
        });
    }

    Ok(JournalEntry {
        id: entry_id,
        entry_number,
        event_type: event_type.to_string(),
        reference_code: reference_code.to_string(),
        description: description.to_string(),
        operator_name: operator_name.to_string(),
        idempotency_key: idempotency_key.to_string(),
        created_at: created,
        lines: saved_lines,
    })
}

fn seed_if_empty(conn: &mut Connection) -> Result<(), DomainError> {
    let cnt: i64 = conn.query_row("SELECT COUNT(*) FROM accounts", [], |r| r.get(0))?;
    if cnt > 0 {
        return Ok(());
    }

    let tx = conn.transaction()?;

    let accounts_seed = [
        ("1010", "Cash Drawer — Sta. Mesa", "asset", "debit"),
        ("1020", "GCash / Maya Clearing", "asset", "debit"),
        ("1200", "Finished Goods Inventory", "asset", "debit"),
        ("2050", "Unearned Revenue / Pre-Orders", "liability", "credit"),
        ("3010", "Kitchen Production Clearing", "equity", "credit"),
        ("4010", "Sales Revenue", "revenue", "credit"),
        ("5010", "Cost of Goods Sold", "expense", "debit"),
        ("5020", "Inventory Spoilage & Shrink Expense", "expense", "debit"),
        ("6020", "Marketing & Promotional Expense", "expense", "debit"),
    ];
    for (code, name, atype, norm) in accounts_seed {
        tx.execute(
            "INSERT INTO accounts (code, name, type, normal_balance) VALUES (?1, ?2, ?3, ?4)",
            params![code, name, atype, norm],
        )?;
    }

    let products_seed: [(&str, &str, &str, &str, i64, i64, i64, Option<&str>, &str, &str); 13] = [
        ("prod-mangoes-cream", "DR-MNG-CRM", "Mangoes & Cream", "single_roll", 29000, 13200, 18, Some("/src/assets/images/roll_mangoes_cream_1795872782736.jpg"), "mangoes_cream", "#F59E0B"),
        ("prod-oreos-cream", "DR-ORO-CRM", "Oreos & Cream", "single_roll", 29000, 12400, 24, Some("/src/assets/images/roll_oreos_cream_1795872785870.jpg"), "oreos_cream", "#4A352C"),
        ("prod-strawberries-cream", "DR-STB-CRM", "Strawberries & Cream", "single_roll", 29000, 13800, 16, Some("/src/assets/images/roll_strawberries_cream_1795872784289.jpg"), "strawberries_cream", "#DC2626"),
        ("prod-avocados-cream", "DR-AVC-CRM", "Avocados & Cream", "single_roll", 29000, 13500, 14, Some("/src/assets/images/roll_avocados_cream_1795872785938.jpg"), "avocados_cream", "#65A30D"),
        ("prod-ube-keso", "DR-UBE-KSO", "Ube & Keso", "single_roll", 29500, 14000, 24, Some("/src/assets/images/roll_ube_keso_1795872786193.jpg"), "ube_keso", "#7C3AED"),
        ("prod-blueberries-cream", "DR-BLB-CRM", "Blueberries & Cream", "single_roll", 29500, 14200, 20, Some("/src/assets/images/roll_blueberries_cream_1795872787304.jpg"), "blueberries_cream", "#4B77BE"),
        ("prod-mangoes-nutella", "DR-MNG-NTL", "Mangoes & Nutella", "single_roll", 29500, 14400, 18, None, "mangoes_nutella", "#B45309"),
        ("prod-mangoes-biscoff", "DR-MNG-BSC", "Mangoes & Biscoff", "single_roll", 29500, 14600, 18, None, "mangoes_biscoff", "#C2610C"),
        ("prod-strawberries-nutella", "DR-STB-NTL", "Strawberries & Nutella", "single_roll", 29500, 14800, 16, None, "strawberries_nutella", "#9E1B24"),
        ("prod-bananas-nutella", "DR-BNN-NTL", "Bananas & Nutella", "single_roll", 29500, 13600, 14, None, "bananas_nutella", "#A16207"),
        ("prod-bananas-biscoff", "DR-BNN-BSC", "Bananas & Biscoff", "single_roll", 29500, 13800, 14, None, "bananas_biscoff", "#B45309"),
        ("prod-box-4", "DR-BOX-04", "Box of 4 Classic Crepe Rolls", "combo_box", 112000, 53400, 16, None, "combo_box_4", "#4B77BE"),
        ("prod-box-6", "DR-BOX-06", "Box of 6 Assorted Rolls", "combo_box", 168000, 81100, 14, None, "combo_box_6", "#9E1B24"),
    ];
    for (id, sku, name, cat, price, cost, shelf, img, vkey, accent) in products_seed {
        tx.execute(
            "INSERT INTO products (id, sku, name, category, retail_price_centavos, unit_cost_centavos, default_shelf_life_hours, image_url, visual_key, accent_color)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![id, sku, name, cat, price, cost, shelf, img, vkey, accent],
        )?;
    }

    for cid in [
        "prod-mangoes-cream",
        "prod-oreos-cream",
        "prod-strawberries-cream",
        "prod-ube-keso",
    ] {
        tx.execute(
            "INSERT INTO combo_components (combo_product_id, component_product_id, required_qty) VALUES ('prod-box-4', ?1, 1)",
            params![cid],
        )?;
    }
    for cid in [
        "prod-mangoes-cream",
        "prod-oreos-cream",
        "prod-strawberries-cream",
        "prod-avocados-cream",
        "prod-ube-keso",
        "prod-blueberries-cream",
    ] {
        tx.execute(
            "INSERT INTO combo_components (combo_product_id, component_product_id, required_qty) VALUES ('prod-box-6', ?1, 1)",
            params![cid],
        )?;
    }

    let hr: i64 = 3_600_000;
    let min: i64 = 60_000;
    let batches_seed: [(&str, &str, i64, i64, i64, i64, i64, &str); 13] = [
        ("BCH-AM-01", "prod-mangoes-cream", -2 * hr, 16 * hr, 14, 10, 13200, "Guimaras sweet mango morning batch"),
        ("BCH-AM-02", "prod-oreos-cream", -90 * min, 22 * hr, 12, 8, 12400, "Dark cocoa crepe shell batch"),
        ("BCH-AM-03", "prod-strawberries-cream", -150 * min, 810 * min, 10, 8, 13800, "Baguio fresh strawberries batch"),
        ("BCH-AM-04A", "prod-avocados-cream", -12 * hr, 108 * min, 4, 2, 13500, "Early chiller tray — FEFO priority"),
        ("BCH-AM-04B", "prod-avocados-cream", -1 * hr, 13 * hr, 6, 4, 13500, "Midday fresh avocado restock"),
        ("BCH-AM-05", "prod-ube-keso", -3 * hr, 21 * hr, 2, 6, 14000, "Low walk-in counter allocation — test combo auto-lockout"),
        ("BCH-AM-06", "prod-blueberries-cream", -2 * hr, 18 * hr, 9, 5, 14200, "Chilled blueberry compote swirl"),
        ("BCH-AM-07", "prod-mangoes-nutella", -2 * hr, 16 * hr, 8, 4, 14400, "Hazelnut cream ribbon batch"),
        ("BCH-AM-08", "prod-mangoes-biscoff", -2 * hr, 16 * hr, 7, 5, 14600, "Crushed Lotus Biscoff crumble"),
        ("BCH-AM-09", "prod-strawberries-nutella", -3 * hr, 13 * hr, 6, 4, 14800, "Fresh strawberry hazelnut batch"),
        ("BCH-OLD-10", "prod-bananas-nutella", -16 * hr, -55 * min, 3, 0, 13600, "Yesterday late tray — expired, awaiting spoilage write-off"),
        ("BCH-AM-10", "prod-bananas-nutella", -1 * hr, 13 * hr, 8, 4, 13600, "Fresh Lakatan banana morning batch"),
        ("BCH-AM-11", "prod-bananas-biscoff", -90 * min, 750 * min, 7, 4, 13800, "Banana & Biscoff cookie butter batch"),
    ];

    let mut opening_inventory_cost: i64 = 0;
    for (code, prod_id, prep_off, exp_off, walkin, online, cost, notes) in batches_seed {
        let total = walkin + online;
        opening_inventory_cost += total * cost;
        tx.execute(
            "INSERT INTO production_batches (
              id, batch_code, product_id, prepared_at, expires_at,
              initial_quantity, walk_in_allocated, online_allocated,
              walk_in_remaining, online_remaining, spoiled_quantity, unit_cost_centavos, notes
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, ?11, ?12)",
            params![
                new_uuid(),
                code,
                prod_id,
                iso_offset_ms(prep_off),
                iso_offset_ms(exp_off),
                total,
                walkin,
                online,
                walkin,
                online,
                cost,
                notes
            ],
        )?;
    }

    write_balanced_journal(
        &tx,
        "batch_production_capitalization",
        "OPENING-STA-MESA",
        "Opening daily chilled crepe roll production batches capitalized into Finished Goods Inventory",
        "Kitchen Lead — Sta. Mesa",
        "seed-opening-inventory-2026",
        vec![
            RawJournalLine {
                account_code: "1200".into(),
                debit_centavos: opening_inventory_cost,
                credit_centavos: 0,
                memo: "Daily chilled crepe batches (walk-in + online pools)".into(),
            },
            RawJournalLine {
                account_code: "3010".into(),
                debit_centavos: 0,
                credit_centavos: opening_inventory_cost,
                memo: "Kitchen production capitalization clearing".into(),
            },
        ],
        Some(iso_offset_ms(-3 * hr)),
    )?;

    let seed_time = iso_offset_ms(-24 * hr);
    for (id, mobile, name, stamps, lifetime, redeemed) in [
        ("cust-mikaela", "09171234567", "Mikaela Santos", 8_i64, 16_i64, 1_i64),
        ("cust-paolo", "09189876543", "Paolo Reyes", 5, 5, 0),
        ("cust-camille", "09954442211", "Camille Lim", 2, 10, 1),
    ] {
        tx.execute(
            "INSERT INTO customers (id, mobile, name, stamp_count, lifetime_rolls, free_rolls_redeemed, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![id, mobile, name, stamps, lifetime, redeemed, seed_time, seed_time],
        )?;
    }

    let seed_preorders = vec![
        (
            "DR-2026-0101",
            "Bianca Mendoza",
            "09175558812",
            "instagram_dm",
            "gcash",
            "GC-9048217341",
            "2:00 PM – 3:00 PM",
            vec![
                OrderLineItem {
                    product_id: "prod-mangoes-cream".into(),
                    sku: "DR-MNG-CRM".into(),
                    name: "Mangoes & Cream".into(),
                    quantity: 2,
                    unit_price_centavos: 29000,
                    line_total_centavos: 58000,
                    is_free_loyalty: None,
                },
                OrderLineItem {
                    product_id: "prod-ube-keso".into(),
                    sku: "DR-UBE-KSO".into(),
                    name: "Ube & Keso".into(),
                    quantity: 1,
                    unit_price_centavos: 29500,
                    line_total_centavos: 29500,
                    is_free_loyalty: None,
                },
            ],
            2 * 13200 + 14000,
            -120 * min,
        ),
        (
            "DR-2026-0102",
            "Jerome Villanueva",
            "09278813409",
            "facebook_dm",
            "maya",
            "MY-7731094822",
            "3:00 PM – 4:00 PM",
            vec![OrderLineItem {
                product_id: "prod-box-4".into(),
                sku: "DR-BOX-04".into(),
                name: "Box of 4 Classic Crepe Rolls".into(),
                quantity: 1,
                unit_price_centavos: 112000,
                line_total_centavos: 112000,
                is_free_loyalty: None,
            }],
            53400,
            -96 * min,
        ),
        (
            "DR-2026-0103",
            "Tricia Soriano",
            "09193320184",
            "web_form",
            "gcash",
            "GC-5519082231",
            "4:00 PM – 5:00 PM",
            vec![
                OrderLineItem {
                    product_id: "prod-strawberries-cream".into(),
                    sku: "DR-STB-CRM".into(),
                    name: "Strawberries & Cream".into(),
                    quantity: 1,
                    unit_price_centavos: 29000,
                    line_total_centavos: 29000,
                    is_free_loyalty: None,
                },
                OrderLineItem {
                    product_id: "prod-blueberries-cream".into(),
                    sku: "DR-BLB-CRM".into(),
                    name: "Blueberries & Cream".into(),
                    quantity: 1,
                    unit_price_centavos: 29500,
                    line_total_centavos: 29500,
                    is_free_loyalty: None,
                },
            ],
            13800 + 14200,
            -72 * min,
        ),
    ];

    for (qr, name, mobile, channel, provider, pref, window, items, cost, offset) in seed_preorders {
        let total: i64 = items.iter().map(|i| i.line_total_centavos).sum();
        let created = iso_offset_ms(offset);
        let je = write_balanced_journal(
            &tx,
            "preorder_payment",
            qr,
            &format!(
                "Pre-paid online order ({channel}) from {name} via {} Ref {pref}",
                provider.to_uppercase()
            ),
            "Social Orders Desk",
            &format!("seed-preorder-{qr}"),
            vec![
                RawJournalLine {
                    account_code: "1020".into(),
                    debit_centavos: total,
                    credit_centavos: 0,
                    memo: format!("{} clearing ref {pref}", provider.to_uppercase()),
                },
                RawJournalLine {
                    account_code: "2050".into(),
                    debit_centavos: 0,
                    credit_centavos: total,
                    memo: format!("Unearned revenue liability for pickup {qr}"),
                },
            ],
            Some(created.clone()),
        )?;

        tx.execute(
            "INSERT INTO preorders (
              id, qr_code, customer_name, customer_mobile, channel,
              payment_provider, payment_reference, total_centavos, total_cost_centavos,
              items_json, status, unearned_journal_id, clearing_journal_id, created_at, picked_up_at, pickup_window
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'prepaid_pending_pickup', ?11, NULL, ?12, NULL, ?13)",
            params![
                new_uuid(),
                qr,
                name,
                mobile,
                channel,
                provider,
                pref,
                total,
                cost,
                serde_json::to_string(&items).unwrap_or_else(|_| "[]".into()),
                je.id,
                created,
                window
            ],
        )?;
    }

    tx.commit()?;
    Ok(())
}

pub fn get_all_products(conn: &Connection) -> Result<Vec<Product>, DomainError> {
    let mut comp_map: HashMap<String, Vec<ComboComponent>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT combo_product_id, component_product_id, required_qty FROM combo_components",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(ComboComponent {
                combo_product_id: r.get(0)?,
                component_product_id: r.get(1)?,
                required_qty: r.get(2)?,
            })
        })?;
        for row in rows {
            let c = row?;
            comp_map
                .entry(c.combo_product_id.clone())
                .or_default()
                .push(c);
        }
    }

    let mut stmt = conn.prepare(
        "SELECT id, sku, name, category, retail_price_centavos, unit_cost_centavos,
                default_shelf_life_hours, image_url, visual_key, accent_color, is_active
         FROM products WHERE is_active = 1 ORDER BY category DESC, rowid ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        let id: String = r.get(0)?;
        let is_active_int: i64 = r.get(10)?;
        Ok(Product {
            components: comp_map.get(&id).cloned(),
            id,
            sku: r.get(1)?,
            name: r.get(2)?,
            category: r.get(3)?,
            retail_price_centavos: r.get(4)?,
            unit_cost_centavos: r.get(5)?,
            default_shelf_life_hours: r.get(6)?,
            image_url: r.get(7)?,
            visual_key: r.get(8)?,
            accent_color: r.get(9)?,
            is_active: is_active_int != 0,
        })
    })?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn get_store_snapshot(conn: &Connection) -> Result<StoreSnapshot, DomainError> {
    let products = get_all_products(conn)?;

    let batches = {
        let mut stmt = conn.prepare(
            "SELECT id, batch_code, product_id, prepared_at, expires_at, initial_quantity,
                    walk_in_allocated, online_allocated, walk_in_remaining, online_remaining,
                    spoiled_quantity, unit_cost_centavos, notes
             FROM production_batches ORDER BY expires_at ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(ProductionBatch {
                id: r.get(0)?,
                batch_code: r.get(1)?,
                product_id: r.get(2)?,
                prepared_at: r.get(3)?,
                expires_at: r.get(4)?,
                initial_quantity: r.get(5)?,
                walk_in_allocated: r.get(6)?,
                online_allocated: r.get(7)?,
                walk_in_remaining: r.get(8)?,
                online_remaining: r.get(9)?,
                spoiled_quantity: r.get(10)?,
                unit_cost_centavos: r.get(11)?,
                notes: r.get(12)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    let customers = {
        let mut stmt = conn.prepare(
            "SELECT id, mobile, name, stamp_count, lifetime_rolls, free_rolls_redeemed, created_at, updated_at
             FROM customers ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(Customer {
                id: r.get(0)?,
                mobile: r.get(1)?,
                name: r.get(2)?,
                stamp_count: r.get(3)?,
                lifetime_rolls: r.get(4)?,
                free_rolls_redeemed: r.get(5)?,
                created_at: r.get(6)?,
                updated_at: r.get(7)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    let preorders = {
        let mut stmt = conn.prepare(
            "SELECT id, qr_code, customer_name, customer_mobile, channel, payment_provider,
                    payment_reference, total_centavos, total_cost_centavos, items_json, status,
                    unearned_journal_id, clearing_journal_id, created_at, picked_up_at, pickup_window
             FROM preorders
             ORDER BY CASE WHEN status = 'prepaid_pending_pickup' THEN 0 ELSE 1 END, created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let items_raw: String = r.get(9)?;
            let items: Vec<OrderLineItem> =
                serde_json::from_str(&items_raw).unwrap_or_default();
            Ok(PreOrder {
                id: r.get(0)?,
                qr_code: r.get(1)?,
                customer_name: r.get(2)?,
                customer_mobile: r.get(3)?,
                channel: r.get(4)?,
                payment_provider: r.get(5)?,
                payment_reference: r.get(6)?,
                total_centavos: r.get(7)?,
                total_cost_centavos: r.get(8)?,
                items,
                status: r.get(10)?,
                unearned_journal_id: r.get(11)?,
                clearing_journal_id: r.get(12)?,
                created_at: r.get(13)?,
                picked_up_at: r.get(14)?,
                pickup_window: r.get(15)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    let mut totals_by_acct: HashMap<String, (i64, i64)> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT account_code, COALESCE(SUM(debit_centavos), 0), COALESCE(SUM(credit_centavos), 0)
             FROM journal_lines GROUP BY account_code",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })?;
        for row in rows {
            let (code, d, c) = row?;
            totals_by_acct.insert(code, (d, c));
        }
    }

    let mut grand_debits: i64 = 0;
    let mut grand_credits: i64 = 0;
    let accounts = {
        let mut stmt =
            conn.prepare("SELECT code, name, type, normal_balance FROM accounts ORDER BY code ASC")?;
        let rows = stmt.query_map([], |r| {
            let code: String = r.get(0)?;
            let name: String = r.get(1)?;
            let account_type: String = r.get(2)?;
            let normal_balance: String = r.get(3)?;
            Ok((code, name, account_type, normal_balance))
        })?;
        let mut list = Vec::new();
        for row in rows {
            let (code, name, account_type, normal_balance) = row?;
            let (d, c) = totals_by_acct.get(&code).copied().unwrap_or((0, 0));
            grand_debits += d;
            grand_credits += c;
            let balance_centavos = if normal_balance == "debit" {
                d - c
            } else {
                c - d
            };
            list.push(Account {
                code,
                name,
                account_type,
                normal_balance,
                debit_total_centavos: d,
                credit_total_centavos: c,
                balance_centavos,
            });
        }
        list
    };

    let trial_balance = TrialBalance {
        total_debits_centavos: grand_debits,
        total_credits_centavos: grand_credits,
        variance_centavos: grand_debits - grand_credits,
        is_balanced: grand_debits == grand_credits,
    };

    let mut lines_by_entry: HashMap<String, Vec<JournalLine>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT jl.id, jl.journal_entry_id, jl.account_code, a.name, jl.debit_centavos, jl.credit_centavos, jl.memo
             FROM journal_lines jl
             JOIN accounts a ON a.code = jl.account_code
             ORDER BY jl.rowid ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(JournalLine {
                id: r.get(0)?,
                journal_entry_id: r.get(1)?,
                account_code: r.get(2)?,
                account_name: r.get(3)?,
                debit_centavos: r.get(4)?,
                credit_centavos: r.get(5)?,
                memo: r.get(6)?,
            })
        })?;
        for row in rows {
            let l = row?;
            lines_by_entry
                .entry(l.journal_entry_id.clone())
                .or_default()
                .push(l);
        }
    }

    let journals = {
        let mut stmt = conn.prepare(
            "SELECT id, entry_number, event_type, reference_code, description, operator_name, idempotency_key, created_at
             FROM journal_entries ORDER BY created_at DESC, rowid DESC LIMIT 120",
        )?;
        let rows = stmt.query_map([], |r| {
            let id: String = r.get(0)?;
            Ok(JournalEntry {
                lines: lines_by_entry.remove(&id).unwrap_or_default(),
                id,
                entry_number: r.get(1)?,
                event_type: r.get(2)?,
                reference_code: r.get(3)?,
                description: r.get(4)?,
                operator_name: r.get(5)?,
                idempotency_key: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    Ok(StoreSnapshot {
        products,
        batches,
        customers,
        preorders,
        accounts,
        journals,
        trial_balance,
        server_time: now_iso(),
    })
}

pub fn lookup_customer(conn: &Connection, mobile: &str) -> Result<Value, DomainError> {
    let trimmed = mobile.trim();
    if !is_valid_ph_mobile(trimmed) {
        return Err(DomainError::new(
            "Must be an 11-digit Philippine mobile number starting with 09",
            400,
            "VALIDATION_ERROR",
        ));
    }
    let row = conn
        .query_row(
            "SELECT id, mobile, name, stamp_count, lifetime_rolls, free_rolls_redeemed, created_at, updated_at
             FROM customers WHERE mobile = ?1",
            params![trimmed],
            |r| {
                Ok(Customer {
                    id: r.get(0)?,
                    mobile: r.get(1)?,
                    name: r.get(2)?,
                    stamp_count: r.get(3)?,
                    lifetime_rolls: r.get(4)?,
                    free_rolls_redeemed: r.get(5)?,
                    created_at: r.get(6)?,
                    updated_at: r.get(7)?,
                })
            },
        )
        .optional()?;

    match row {
        None => Ok(json!({ "found": false, "mobile": trimmed })),
        Some(c) => Ok(json!({ "found": true, "customer": c })),
    }
}

fn expand_to_single_rolls(
    conn: &Connection,
    requested: &[ItemQty],
) -> Result<(HashMap<String, i64>, HashMap<String, Product>), DomainError> {
    let all = get_all_products(conn)?;
    let product_map: HashMap<String, Product> =
        all.into_iter().map(|p| (p.id.clone(), p)).collect();
    let mut needs: HashMap<String, i64> = HashMap::new();

    for item in requested {
        let prod = product_map.get(&item.product_id).ok_or_else(|| {
            DomainError::new(
                format!("Product not found or inactive: {}", item.product_id),
                404,
                "PRODUCT_NOT_FOUND",
            )
        })?;
        if !prod.is_active {
            return Err(DomainError::new(
                format!("Product not found or inactive: {}", item.product_id),
                404,
                "PRODUCT_NOT_FOUND",
            ));
        }
        if item.quantity <= 0 {
            return Err(DomainError::new(
                format!("Invalid quantity for {}", prod.name),
                400,
                "INVALID_QUANTITY",
            ));
        }

        if prod.category == "single_roll" {
            *needs.entry(prod.id.clone()).or_insert(0) += item.quantity;
        } else {
            let comps = prod.components.as_deref().unwrap_or(&[]);
            if comps.is_empty() {
                return Err(DomainError::new(
                    format!("Combo box {} has no components configured.", prod.name),
                    400,
                    "INVALID_COMBO",
                ));
            }
            for c in comps {
                *needs.entry(c.component_product_id.clone()).or_insert(0) +=
                    c.required_qty * item.quantity;
            }
        }
    }

    Ok((needs, product_map))
}

fn deduct_fefo_stock(
    tx: &Transaction<'_>,
    pool: &str,
    needs: &HashMap<String, i64>,
    product_map: &HashMap<String, Product>,
) -> Result<i64, DomainError> {
    let now = now_iso();
    let col = if pool == "walk_in" {
        "walk_in_remaining"
    } else {
        "online_remaining"
    };

    let mut conflicts: Vec<StockConflictDetail> = Vec::new();
    for (prod_id, &needed) in needs {
        let (avail_walkin, avail_online): (i64, i64) = tx.query_row(
            "SELECT
               COALESCE(SUM(CASE WHEN expires_at > ?1 THEN walk_in_remaining ELSE 0 END), 0),
               COALESCE(SUM(CASE WHEN expires_at > ?1 THEN online_remaining ELSE 0 END), 0)
             FROM production_batches WHERE product_id = ?2",
            params![now, prod_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;

        let avail = if pool == "walk_in" {
            avail_walkin
        } else {
            avail_online
        };
        if avail < needed {
            let p = product_map.get(prod_id);
            conflicts.push(StockConflictDetail {
                product_id: prod_id.clone(),
                sku: p.map(|x| x.sku.clone()).unwrap_or_else(|| prod_id.clone()),
                name: p.map(|x| x.name.clone()).unwrap_or_else(|| prod_id.clone()),
                requested_qty: needed,
                available_walk_in: avail_walkin,
                available_online: avail_online,
            });
        }
    }

    if !conflicts.is_empty() {
        let summary: Vec<String> = conflicts
            .iter()
            .map(|c| {
                let left = if pool == "walk_in" {
                    c.available_walk_in
                } else {
                    c.available_online
                };
                format!("{} (need {}, {} left)", c.name, c.requested_qty, left)
            })
            .collect();
        let pool_label = if pool == "walk_in" {
            "walk-in counter"
        } else {
            "online pre-order"
        };
        return Err(DomainError::with_details(
            format!(
                "Insufficient unexpired {pool_label} stock: {}",
                summary.join("; ")
            ),
            409,
            "STOCK_CONFLICT",
            json!(conflicts),
        ));
    }

    let mut total_cost: i64 = 0;
    let select_sql = format!(
        "SELECT id, {col}, unit_cost_centavos
         FROM production_batches
         WHERE product_id = ?1 AND expires_at > ?2 AND {col} > 0
         ORDER BY expires_at ASC, prepared_at ASC"
    );
    let update_sql =
        format!("UPDATE production_batches SET {col} = {col} - ?1 WHERE id = ?2 AND {col} >= ?1");

    for (prod_id, &needed) in needs {
        let mut remaining = needed;
        let batches: Vec<(String, i64, i64)> = {
            let mut stmt = tx.prepare(&select_sql)?;
            let rows = stmt.query_map(params![prod_id, now], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?;
            rows.collect::<Result<Vec<_>, _>>()?
        };

        for (bid, qty, cost) in batches {
            if remaining <= 0 {
                break;
            }
            let take = qty.min(remaining);
            let changes = tx.execute(&update_sql, params![take, bid])?;
            if changes != 1 {
                return Err(DomainError::new(
                    "Concurrent inventory contention detected. Please retry.",
                    409,
                    "STOCK_CONFLICT",
                ));
            }
            total_cost += take * cost;
            remaining -= take;
        }

        if remaining > 0 {
            return Err(DomainError::new(
                "Inventory deduction shortfall during commit.",
                409,
                "STOCK_CONFLICT",
            ));
        }
    }

    Ok(total_cost)
}

pub fn execute_pos_sale(
    conn: &mut Connection,
    payload: PosSalePayload,
) -> Result<Value, DomainError> {
    let tx = conn.transaction()?;

    if let Some(existing) = tx
        .query_row(
            "SELECT response_json FROM idempotency_receipts WHERE idempotency_key = ?1",
            params![payload.idempotency_key],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        if let Ok(v) = serde_json::from_str::<Value>(&existing) {
            return Ok(v);
        }
    }

    let redeem_id = payload
        .redeem_free_roll_product_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string());

    if payload.items.is_empty() && redeem_id.is_none() {
        return Err(DomainError::new(
            "Cart is empty. Add at least one roll or redeem a loyalty roll.",
            400,
            "EMPTY_CART",
        ));
    }

    if (payload.payment_method == "gcash" || payload.payment_method == "maya")
        && !payload.items.is_empty()
    {
        let pref = payload.payment_reference.as_deref().unwrap_or("").trim();
        if pref.len() < 4 {
            return Err(DomainError::new(
                "GCash / Maya payment reference number is required.",
                400,
                "MISSING_PAYMENT_REF",
            ));
        }
    }

    let mut expanded = payload.items.clone();
    if let Some(ref fid) = redeem_id {
        expanded.push(ItemQty {
            product_id: fid.clone(),
            quantity: 1,
        });
    }

    let (component_needs, product_map) = expand_to_single_rolls(&tx, &expanded)?;

    let cust_mobile = payload
        .customer_mobile
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    let mut customer: Option<Customer> = None;
    if let Some(ref mobile) = cust_mobile {
        if !is_valid_ph_mobile(mobile) {
            return Err(DomainError::new(
                "Must be an 11-digit Philippine mobile number starting with 09",
                400,
                "VALIDATION_ERROR",
            ));
        }
        let existing_cust = tx
            .query_row(
                "SELECT id, mobile, name, stamp_count, lifetime_rolls, free_rolls_redeemed, created_at, updated_at
                 FROM customers WHERE mobile = ?1",
                params![mobile],
                |r| {
                    Ok(Customer {
                        id: r.get(0)?,
                        mobile: r.get(1)?,
                        name: r.get(2)?,
                        stamp_count: r.get(3)?,
                        lifetime_rolls: r.get(4)?,
                        free_rolls_redeemed: r.get(5)?,
                        created_at: r.get(6)?,
                        updated_at: r.get(7)?,
                    })
                },
            )
            .optional()?;

        customer = match existing_cust {
            Some(c) => Some(c),
            None => {
                let now = now_iso();
                let cid = new_uuid();
                let cname = payload
                    .customer_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Walk-in Guest")
                    .to_string();
                tx.execute(
                    "INSERT INTO customers (id, mobile, name, stamp_count, lifetime_rolls, free_rolls_redeemed, created_at, updated_at)
                     VALUES (?1, ?2, ?3, 0, 0, 0, ?4, ?5)",
                    params![cid, mobile, cname, now, now],
                )?;
                Some(Customer {
                    id: cid,
                    mobile: mobile.clone(),
                    name: cname,
                    stamp_count: 0,
                    lifetime_rolls: 0,
                    free_rolls_redeemed: 0,
                    created_at: now.clone(),
                    updated_at: now,
                })
            }
        };
    }

    let mut free_roll_prod: Option<&Product> = None;
    if let Some(ref fid) = redeem_id {
        let cust = customer.as_ref().ok_or_else(|| {
            DomainError::new(
                "Enter an 11-digit customer mobile number to redeem a free loyalty roll.",
                400,
                "MISSING_LOYALTY_MOBILE",
            )
        })?;
        if cust.stamp_count < 8 {
            return Err(DomainError::new(
                format!(
                    "Customer has {}/8 stamps — 8 stamps required for a free roll.",
                    cust.stamp_count
                ),
                400,
                "INSUFFICIENT_STAMPS",
            ));
        }
        let p = product_map.get(fid).ok_or_else(|| {
            DomainError::new(
                "Loyalty free reward must be a single crepe roll flavor.",
                400,
                "INVALID_REWARD_SKU",
            )
        })?;
        if p.category != "single_roll" {
            return Err(DomainError::new(
                "Loyalty free reward must be a single crepe roll flavor.",
                400,
                "INVALID_REWARD_SKU",
            ));
        }
        free_roll_prod = Some(p);
    }

    let total_cogs_centavos = deduct_fefo_stock(&tx, "walk_in", &component_needs, &product_map)?;

    let mut paid_total_centavos: i64 = 0;
    let mut earned_stamps: i64 = 0;
    let mut receipt_items: Vec<OrderLineItem> = Vec::new();

    for item in &payload.items {
        let p = &product_map[&item.product_id];
        let line_total = p.retail_price_centavos * item.quantity;
        paid_total_centavos += line_total;
        receipt_items.push(OrderLineItem {
            product_id: p.id.clone(),
            sku: p.sku.clone(),
            name: p.name.clone(),
            quantity: item.quantity,
            unit_price_centavos: p.retail_price_centavos,
            line_total_centavos: line_total,
            is_free_loyalty: None,
        });

        if p.category == "single_roll" {
            earned_stamps += item.quantity;
        } else {
            let rolls_per_combo: i64 = p
                .components
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .map(|c| c.required_qty)
                .sum();
            earned_stamps += rolls_per_combo * item.quantity;
        }
    }

    let free_roll_retail_centavos = free_roll_prod
        .map(|p| p.retail_price_centavos)
        .unwrap_or(0);
    if let Some(fp) = free_roll_prod {
        receipt_items.push(OrderLineItem {
            product_id: fp.id.clone(),
            sku: fp.sku.clone(),
            name: format!("{} (Loyalty Reward)", fp.name),
            quantity: 1,
            unit_price_centavos: fp.retail_price_centavos,
            line_total_centavos: 0,
            is_free_loyalty: Some(true),
        });
    }

    let ms_str = Utc::now().timestamp_millis().to_string();
    let suffix = &ms_str[ms_str.len().saturating_sub(6)..];
    let receipt_code = format!("POS-{suffix}");

    let mut lines = Vec::new();
    if paid_total_centavos > 0 {
        let clearing_acct = if payload.payment_method == "cash" {
            "1010"
        } else {
            "1020"
        };
        let memo = if payload.payment_method == "cash" {
            format!("Walk-in cash tender ({receipt_code})")
        } else {
            format!(
                "{} Ref {}",
                payload.payment_method.to_uppercase(),
                payload.payment_reference.as_deref().unwrap_or("").trim()
            )
        };
        lines.push(RawJournalLine {
            account_code: clearing_acct.into(),
            debit_centavos: paid_total_centavos,
            credit_centavos: 0,
            memo,
        });
        lines.push(RawJournalLine {
            account_code: "4010".into(),
            debit_centavos: 0,
            credit_centavos: paid_total_centavos,
            memo: format!("Counter walk-in crepe roll sales ({receipt_code})"),
        });
    }

    if let Some(fp) = free_roll_prod {
        if free_roll_retail_centavos > 0 {
            lines.push(RawJournalLine {
                account_code: "6020".into(),
                debit_centavos: free_roll_retail_centavos,
                credit_centavos: 0,
                memo: format!(
                    "Buy 8 Get 1 Free loyalty redemption — {} ({})",
                    fp.name,
                    cust_mobile.as_deref().unwrap_or("")
                ),
            });
            lines.push(RawJournalLine {
                account_code: "4010".into(),
                debit_centavos: 0,
                credit_centavos: free_roll_retail_centavos,
                memo: format!("Gross revenue recognition for loyalty free roll ({})", fp.sku),
            });
        }
    }

    if total_cogs_centavos > 0 {
        lines.push(RawJournalLine {
            account_code: "5010".into(),
            debit_centavos: total_cogs_centavos,
            credit_centavos: 0,
            memo: format!("FEFO Cost of Goods Sold ({receipt_code})"),
        });
        lines.push(RawJournalLine {
            account_code: "1200".into(),
            debit_centavos: 0,
            credit_centavos: total_cogs_centavos,
            memo: format!("Finished Goods Inventory draw-down ({receipt_code})"),
        });
    }

    let event_type = if free_roll_prod.is_some() && paid_total_centavos == 0 {
        "pos_loyalty_redemption"
    } else {
        "pos_walkin_sale"
    };
    let description = match free_roll_prod {
        Some(fp) => format!(
            "Walk-in POS {receipt_code} ({}) + 8-Stamp Free Roll Redemption ({})",
            payload.payment_method.to_uppercase(),
            fp.name
        ),
        None => format!(
            "Walk-in POS {receipt_code} via {}",
            payload.payment_method.to_uppercase()
        ),
    };
    let op = if payload.operator_name.trim().is_empty() {
        "Counter Staff"
    } else {
        payload.operator_name.trim()
    };

    let journal = write_balanced_journal(
        &tx,
        event_type,
        &receipt_code,
        &description,
        op,
        &payload.idempotency_key,
        lines,
        None,
    )?;

    let mut updated_customer: Option<Customer> = None;
    if let Some(cust) = customer {
        let now = now_iso();
        let stamp_delta = earned_stamps - if free_roll_prod.is_some() { 8 } else { 0 };
        let new_stamp_count = cust.stamp_count + stamp_delta;
        let new_lifetime =
            cust.lifetime_rolls + earned_stamps + if free_roll_prod.is_some() { 1 } else { 0 };
        let new_redeemed = cust.free_rolls_redeemed + if free_roll_prod.is_some() { 1 } else { 0 };

        tx.execute(
            "UPDATE customers SET stamp_count = ?1, lifetime_rolls = ?2, free_rolls_redeemed = ?3, updated_at = ?4 WHERE id = ?5",
            params![new_stamp_count, new_lifetime, new_redeemed, now, cust.id],
        )?;

        if free_roll_prod.is_some() {
            tx.execute(
                "INSERT INTO loyalty_events (id, customer_id, journal_entry_id, delta_stamps, event_type, created_at)
                 VALUES (?1, ?2, ?3, -8, 'redeemed', ?4)",
                params![new_uuid(), cust.id, journal.id, now],
            )?;
        }
        if earned_stamps > 0 {
            tx.execute(
                "INSERT INTO loyalty_events (id, customer_id, journal_entry_id, delta_stamps, event_type, created_at)
                 VALUES (?1, ?2, ?3, ?4, 'earned', ?5)",
                params![new_uuid(), cust.id, journal.id, earned_stamps, now],
            )?;
        }

        updated_customer = Some(Customer {
            id: cust.id,
            mobile: cust.mobile,
            name: cust.name,
            stamp_count: new_stamp_count,
            lifetime_rolls: new_lifetime,
            free_rolls_redeemed: new_redeemed,
            created_at: cust.created_at,
            updated_at: now,
        });
    }

    let result = json!({
        "receiptCode": receipt_code,
        "paidTotalCentavos": paid_total_centavos,
        "freeRollRetailCentavos": free_roll_retail_centavos,
        "totalCogsCentavos": total_cogs_centavos,
        "items": receipt_items,
        "journal": journal,
        "customer": updated_customer,
    });

    tx.execute(
        "INSERT INTO idempotency_receipts (idempotency_key, response_json, created_at) VALUES (?1, ?2, ?3)",
        params![payload.idempotency_key, result.to_string(), now_iso()],
    )?;

    tx.commit()?;
    Ok(result)
}

pub fn create_preorder(
    conn: &mut Connection,
    payload: PreOrderCreatePayload,
) -> Result<Value, DomainError> {
    if !is_valid_ph_mobile(payload.customer_mobile.trim()) {
        return Err(DomainError::new(
            "Must be an 11-digit Philippine mobile number starting with 09",
            400,
            "VALIDATION_ERROR",
        ));
    }

    let tx = conn.transaction()?;

    if let Some(existing) = tx
        .query_row(
            "SELECT response_json FROM idempotency_receipts WHERE idempotency_key = ?1",
            params![payload.idempotency_key],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        if let Ok(v) = serde_json::from_str::<Value>(&existing) {
            return Ok(v);
        }
    }

    if payload.items.is_empty() {
        return Err(DomainError::new(
            "Select at least one crepe roll or combo for the pre-order.",
            400,
            "EMPTY_PREORDER",
        ));
    }

    let (component_needs, product_map) = expand_to_single_rolls(&tx, &payload.items)?;
    let total_cost_centavos = deduct_fefo_stock(&tx, "online", &component_needs, &product_map)?;

    let mut total_centavos: i64 = 0;
    let order_items: Vec<OrderLineItem> = payload
        .items
        .iter()
        .map(|i| {
            let p = &product_map[&i.product_id];
            let line_total = p.retail_price_centavos * i.quantity;
            total_centavos += line_total;
            OrderLineItem {
                product_id: p.id.clone(),
                sku: p.sku.clone(),
                name: p.name.clone(),
                quantity: i.quantity,
                unit_price_centavos: p.retail_price_centavos,
                line_total_centavos: line_total,
                is_free_loyalty: None,
            }
        })
        .collect();

    let cnt: i64 = tx.query_row("SELECT COUNT(*) FROM preorders", [], |r| r.get(0))?;
    let qr_code = format!("DR-2026-{:04}", cnt + 101);
    let now = now_iso();

    let journal = write_balanced_journal(
        &tx,
        "preorder_payment",
        &qr_code,
        &format!(
            "Pre-paid {} order from {} ({}) via {} Ref {}",
            payload.channel.replace('_', " "),
            payload.customer_name.trim(),
            payload.customer_mobile.trim(),
            payload.payment_provider.to_uppercase(),
            payload.payment_reference.trim()
        ),
        if payload.operator_name.trim().is_empty() {
            "Social Orders Desk"
        } else {
            payload.operator_name.trim()
        },
        &payload.idempotency_key,
        vec![
            RawJournalLine {
                account_code: "1020".into(),
                debit_centavos: total_centavos,
                credit_centavos: 0,
                memo: format!(
                    "{} clearing ref {}",
                    payload.payment_provider.to_uppercase(),
                    payload.payment_reference.trim()
                ),
            },
            RawJournalLine {
                account_code: "2050".into(),
                debit_centavos: 0,
                credit_centavos: total_centavos,
                memo: format!("Unearned revenue liability for pickup {qr_code}"),
            },
        ],
        Some(now.clone()),
    )?;

    let preorder_id = new_uuid();
    let window = if payload.pickup_window.trim().is_empty() {
        "Same Day Chilled Pickup"
    } else {
        payload.pickup_window.trim()
    };

    tx.execute(
        "INSERT INTO preorders (
          id, qr_code, customer_name, customer_mobile, channel,
          payment_provider, payment_reference, total_centavos, total_cost_centavos,
          items_json, status, unearned_journal_id, clearing_journal_id, created_at, picked_up_at, pickup_window
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'prepaid_pending_pickup', ?11, NULL, ?12, NULL, ?13)",
        params![
            preorder_id,
            qr_code,
            payload.customer_name.trim(),
            payload.customer_mobile.trim(),
            payload.channel,
            payload.payment_provider,
            payload.payment_reference.trim(),
            total_centavos,
            total_cost_centavos,
            serde_json::to_string(&order_items).unwrap_or_else(|_| "[]".into()),
            journal.id,
            now,
            window
        ],
    )?;

    let result = json!({
        "preorderId": preorder_id,
        "qrCode": qr_code,
        "totalCentavos": total_centavos,
        "journal": journal
    });

    tx.execute(
        "INSERT INTO idempotency_receipts (idempotency_key, response_json, created_at) VALUES (?1, ?2, ?3)",
        params![payload.idempotency_key, result.to_string(), now],
    )?;

    tx.commit()?;
    Ok(result)
}

pub fn complete_preorder_pickup(
    conn: &mut Connection,
    preorder_id: &str,
    payload: PickupCompletePayload,
) -> Result<Value, DomainError> {
    let tx = conn.transaction()?;

    if let Some(existing) = tx
        .query_row(
            "SELECT response_json FROM idempotency_receipts WHERE idempotency_key = ?1",
            params![payload.idempotency_key],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        if let Ok(v) = serde_json::from_str::<Value>(&existing) {
            return Ok(v);
        }
    }

    let po = tx
        .query_row(
            "SELECT id, qr_code, customer_name, payment_reference, total_centavos, total_cost_centavos, status
             FROM preorders WHERE id = ?1",
            params![preorder_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, i64>(5)?,
                    r.get::<_, String>(6)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| DomainError::new("Pre-order not found.", 404, "PREORDER_NOT_FOUND"))?;

    let (id, qr_code, customer_name, payment_ref, total_centavos, total_cost_centavos, status) = po;

    if status == "completed" {
        return Err(DomainError::new(
            format!("Order {qr_code} was already picked up and cleared."),
            409,
            "ALREADY_PICKED_UP",
        ));
    }

    if !payload.verified_reference.trim().is_empty()
        && payload.verified_reference.trim().to_uppercase() != payment_ref.trim().to_uppercase()
    {
        return Err(DomainError::new(
            format!("Payment reference mismatch. Expected {payment_ref}."),
            400,
            "PAYMENT_REF_MISMATCH",
        ));
    }

    let now = now_iso();
    let mut lines = vec![
        RawJournalLine {
            account_code: "2050".into(),
            debit_centavos: total_centavos,
            credit_centavos: 0,
            memo: format!("Clear unearned revenue liability on counter handoff ({qr_code})"),
        },
        RawJournalLine {
            account_code: "4010".into(),
            debit_centavos: 0,
            credit_centavos: total_centavos,
            memo: format!("Realized sales revenue on pickup ({qr_code})"),
        },
    ];

    if total_cost_centavos > 0 {
        lines.push(RawJournalLine {
            account_code: "5010".into(),
            debit_centavos: total_cost_centavos,
            credit_centavos: 0,
            memo: format!("COGS recognition for picked-up pre-order ({qr_code})"),
        });
        lines.push(RawJournalLine {
            account_code: "1200".into(),
            debit_centavos: 0,
            credit_centavos: total_cost_centavos,
            memo: format!("Finished Goods Inventory release ({qr_code})"),
        });
    }

    let journal = write_balanced_journal(
        &tx,
        "preorder_pickup_clearing",
        &qr_code,
        &format!(
            "Express Pickup completed for {customer_name} ({qr_code}) — cleared Unearned Revenue to Sales"
        ),
        if payload.operator_name.trim().is_empty() {
            "Counter Staff"
        } else {
            payload.operator_name.trim()
        },
        &payload.idempotency_key,
        lines,
        Some(now.clone()),
    )?;

    tx.execute(
        "UPDATE preorders SET status = 'completed', clearing_journal_id = ?1, picked_up_at = ?2 WHERE id = ?3",
        params![journal.id, now, id],
    )?;

    let result = json!({
        "preorderId": id,
        "qrCode": qr_code,
        "journal": journal
    });

    tx.execute(
        "INSERT INTO idempotency_receipts (idempotency_key, response_json, created_at) VALUES (?1, ?2, ?3)",
        params![payload.idempotency_key, result.to_string(), now],
    )?;

    tx.commit()?;
    Ok(result)
}

pub fn create_production_batch(
    conn: &mut Connection,
    input: BatchCreateInput,
) -> Result<Value, DomainError> {
    let tx = conn.transaction()?;

    let prod = tx
        .query_row(
            "SELECT id, name, category, unit_cost_centavos FROM products WHERE id = ?1",
            params![input.product_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| {
            DomainError::new(
                "Batches can only be allocated to single crepe roll SKUs.",
                400,
                "INVALID_BATCH_SKU",
            )
        })?;

    let (prod_id, prod_name, prod_cat, default_cost) = prod;
    if prod_cat != "single_roll" {
        return Err(DomainError::new(
            "Batches can only be allocated to single crepe roll SKUs.",
            400,
            "INVALID_BATCH_SKU",
        ));
    }

    let total_qty = input.walk_in_allocated + input.online_allocated;
    if total_qty <= 0 || input.walk_in_allocated < 0 || input.online_allocated < 0 {
        return Err(DomainError::new(
            "Total batch quantity must be greater than zero.",
            400,
            "INVALID_QUANTITY",
        ));
    }

    let unit_cost = input.unit_cost_centavos.unwrap_or(default_cost);
    let prepared_at = now_iso();
    let expires_at = iso_offset_ms(input.shelf_life_hours * 3_600_000);
    let cnt: i64 = tx.query_row("SELECT COUNT(*) FROM production_batches", [], |r| r.get(0))?;
    let date_stamp = Utc::now().format("%m%d").to_string();
    let batch_code = format!("BCH-{date_stamp}-{:02}", cnt + 1);
    let id = new_uuid();
    let notes = input
        .notes
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    tx.execute(
        "INSERT INTO production_batches (
          id, batch_code, product_id, prepared_at, expires_at,
          initial_quantity, walk_in_allocated, online_allocated,
          walk_in_remaining, online_remaining, spoiled_quantity, unit_cost_centavos, notes
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, ?11, ?12)",
        params![
            id,
            batch_code,
            prod_id,
            prepared_at,
            expires_at,
            total_qty,
            input.walk_in_allocated,
            input.online_allocated,
            input.walk_in_allocated,
            input.online_allocated,
            unit_cost,
            notes
        ],
    )?;

    let total_cost = total_qty * unit_cost;
    let journal = write_balanced_journal(
        &tx,
        "batch_production_capitalization",
        &batch_code,
        &format!(
            "Allocated chilled batch {batch_code} ({prod_name}: {} walk-in / {} online)",
            input.walk_in_allocated, input.online_allocated
        ),
        if input.operator_name.trim().is_empty() {
            "Kitchen Lead"
        } else {
            input.operator_name.trim()
        },
        &format!("batch-{id}"),
        vec![
            RawJournalLine {
                account_code: "1200".into(),
                debit_centavos: total_cost,
                credit_centavos: 0,
                memo: format!("Chilled production batch {batch_code} ({total_qty} rolls @ {unit_cost}c)"),
            },
            RawJournalLine {
                account_code: "3010".into(),
                debit_centavos: 0,
                credit_centavos: total_cost,
                memo: format!("Kitchen production clearing ({batch_code})"),
            },
        ],
        Some(prepared_at),
    )?;

    tx.commit()?;
    Ok(json!({ "id": id, "batchCode": batch_code, "journal": journal }))
}

pub fn reallocate_batch_pool(
    conn: &mut Connection,
    batch_id: &str,
    input: BatchReallocateInput,
) -> Result<Value, DomainError> {
    let tx = conn.transaction()?;

    let row = tx
        .query_row(
            "SELECT id, expires_at, walk_in_remaining, online_remaining FROM production_batches WHERE id = ?1",
            params![batch_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| DomainError::new("Batch not found.", 404, "BATCH_NOT_FOUND"))?;

    let (id, expires_at, walkin_rem, online_rem) = row;
    if expires_at <= now_iso() {
        return Err(DomainError::new(
            "Expired batches cannot be reallocated for sale. Dispose via Shelf Life Monitor.",
            400,
            "BATCH_EXPIRED",
        ));
    }
    if input.quantity <= 0 {
        return Err(DomainError::new(
            "Transfer quantity must be a positive integer.",
            400,
            "INVALID_QUANTITY",
        ));
    }

    if input.direction == "online_to_walkin" {
        if online_rem < input.quantity {
            return Err(DomainError::new(
                format!("Only {online_rem} units left in online pool."),
                409,
                "INSUFFICIENT_POOL",
            ));
        }
        tx.execute(
            "UPDATE production_batches
             SET online_remaining = online_remaining - ?1,
                 walk_in_remaining = walk_in_remaining + ?1,
                 online_allocated = MAX(0, online_allocated - ?1),
                 walk_in_allocated = walk_in_allocated + ?1
             WHERE id = ?2",
            params![input.quantity, id],
        )?;
    } else {
        if walkin_rem < input.quantity {
            return Err(DomainError::new(
                format!("Only {walkin_rem} units left in walk-in pool."),
                409,
                "INSUFFICIENT_POOL",
            ));
        }
        tx.execute(
            "UPDATE production_batches
             SET walk_in_remaining = walk_in_remaining - ?1,
                 online_remaining = online_remaining + ?1,
                 walk_in_allocated = MAX(0, walk_in_allocated - ?1),
                 online_allocated = online_allocated + ?1
             WHERE id = ?2",
            params![input.quantity, id],
        )?;
    }

    tx.commit()?;
    Ok(json!({ "ok": true, "batchId": id }))
}

pub fn reallocate_sku_online_to_walkin(
    conn: &mut Connection,
    product_id: &str,
    quantity: i64,
) -> Result<Value, DomainError> {
    let tx = conn.transaction()?;
    let now = now_iso();

    let batches: Vec<(String, i64)> = {
        let mut stmt = tx.prepare(
            "SELECT id, online_remaining FROM production_batches
             WHERE product_id = ?1 AND expires_at > ?2 AND online_remaining > 0
             ORDER BY expires_at ASC",
        )?;
        let rows = stmt.query_map(params![product_id, now], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    let total_avail: i64 = batches.iter().map(|(_, q)| *q).sum();
    if total_avail < quantity {
        return Err(DomainError::new(
            format!("Only {total_avail} online units available to reallocate."),
            409,
            "INSUFFICIENT_ONLINE_POOL",
        ));
    }

    let mut rem = quantity;
    for (bid, online_rem) in batches {
        if rem <= 0 {
            break;
        }
        let mv = online_rem.min(rem);
        tx.execute(
            "UPDATE production_batches
             SET online_remaining = online_remaining - ?1,
                 walk_in_remaining = walk_in_remaining + ?1,
                 online_allocated = MAX(0, online_allocated - ?1),
                 walk_in_allocated = walk_in_allocated + ?1
             WHERE id = ?2",
            params![mv, bid],
        )?;
        rem -= mv;
    }

    tx.commit()?;
    Ok(json!({ "moved": quantity }))
}

pub fn dispose_batch_spoilage(
    conn: &mut Connection,
    batch_id: &str,
    input: BatchDisposeInput,
) -> Result<Value, DomainError> {
    let tx = conn.transaction()?;

    let row = tx
        .query_row(
            "SELECT id, batch_code, product_id, walk_in_remaining, online_remaining, unit_cost_centavos
             FROM production_batches WHERE id = ?1",
            params![batch_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, i64>(5)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| DomainError::new("Batch not found.", 404, "BATCH_NOT_FOUND"))?;

    let (id, batch_code, product_id, walkin_rem, online_rem, unit_cost) = row;
    let (prod_name, prod_sku): (String, String) = tx.query_row(
        "SELECT name, sku FROM products WHERE id = ?1",
        params![product_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;

    let remove_walkin = if input.pool == "online" { 0 } else { walkin_rem };
    let remove_online = if input.pool == "walk_in" { 0 } else { online_rem };
    let disposed_units = remove_walkin + remove_online;

    if disposed_units <= 0 {
        return Err(DomainError::new(
            "No remaining units in selected pool to dispose.",
            400,
            "NOTHING_TO_DISPOSE",
        ));
    }

    tx.execute(
        "UPDATE production_batches
         SET walk_in_remaining = walk_in_remaining - ?1,
             online_remaining = online_remaining - ?2,
             spoiled_quantity = spoiled_quantity + ?3
         WHERE id = ?4",
        params![remove_walkin, remove_online, disposed_units, id],
    )?;

    let write_off_centavos = disposed_units * unit_cost;
    let journal = write_balanced_journal(
        &tx,
        "spoilage_writeoff",
        &format!("SPL-{batch_code}"),
        &format!(
            "Shelf-life spoilage disposal for {batch_code} ({prod_name}, {disposed_units} rolls): {}",
            input.reason
        ),
        if input.operator_name.trim().is_empty() {
            "Kitchen Lead"
        } else {
            input.operator_name.trim()
        },
        &format!("spoilage-{id}-{}", Utc::now().timestamp_millis()),
        vec![
            RawJournalLine {
                account_code: "5020".into(),
                debit_centavos: write_off_centavos,
                credit_centavos: 0,
                memo: format!("Spoilage & shrink expense ({disposed_units}× {prod_sku} @ {unit_cost}c)"),
            },
            RawJournalLine {
                account_code: "1200".into(),
                debit_centavos: 0,
                credit_centavos: write_off_centavos,
                memo: format!("Finished Goods Inventory write-off ({batch_code})"),
            },
        ],
        None,
    )?;

    tx.commit()?;
    Ok(json!({
        "disposedUnits": disposed_units,
        "writeOffCentavos": write_off_centavos,
        "journal": journal
    }))
}

pub fn create_custom_product(
    conn: &mut Connection,
    input: CustomProductInput,
) -> Result<Value, DomainError> {
    let tx = conn.transaction()?;

    let clean_sku = input.sku.trim().to_uppercase();
    let exists: Option<String> = tx
        .query_row(
            "SELECT id FROM products WHERE sku = ?1",
            params![clean_sku],
            |r| r.get(0),
        )
        .optional()?;
    if exists.is_some() {
        return Err(DomainError::new(
            format!("SKU {clean_sku} already exists."),
            409,
            "DUPLICATE_SKU",
        ));
    }

    let id = format!("prod-custom-{}", &new_uuid()[..8]);
    let mut computed_cost = input.unit_cost_centavos;

    if input.category == "combo_box" {
        let comps = input.components.as_deref().unwrap_or(&[]);
        if comps.is_empty() {
            return Err(DomainError::new(
                "Combo box must include at least one single crepe roll component.",
                400,
                "MISSING_COMPONENTS",
            ));
        }
        computed_cost = 0;
        for c in comps {
            let row = tx
                .query_row(
                    "SELECT unit_cost_centavos, category FROM products WHERE id = ?1",
                    params![c.component_product_id],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()?;
            match row {
                Some((ucost, cat)) if cat == "single_roll" => {
                    computed_cost += ucost * c.required_qty;
                }
                _ => {
                    return Err(DomainError::new(
                        "Combo components must be valid single crepe rolls.",
                        400,
                        "INVALID_COMPONENT",
                    ));
                }
            }
        }
    }

    let visual_key = if input.category == "combo_box" {
        "combo_box_custom"
    } else {
        "custom_roll"
    };
    let accent = if input.accent_color.trim().is_empty() {
        "#9E1B24"
    } else {
        input.accent_color.trim()
    };

    tx.execute(
        "INSERT INTO products (id, sku, name, category, retail_price_centavos, unit_cost_centavos, default_shelf_life_hours, image_url, visual_key, accent_color)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            id,
            clean_sku,
            input.name.trim(),
            input.category,
            input.retail_price_centavos,
            computed_cost,
            input.default_shelf_life_hours,
            input.image_url,
            visual_key,
            accent
        ],
    )?;

    if input.category == "combo_box" {
        if let Some(comps) = input.components {
            for c in comps {
                tx.execute(
                    "INSERT INTO combo_components (combo_product_id, component_product_id, required_qty) VALUES (?1, ?2, ?3)",
                    params![id, c.component_product_id, c.required_qty],
                )?;
            }
        }
    }

    tx.commit()?;
    Ok(json!({ "id": id, "sku": clean_sku }))
}

pub fn update_product(
    conn: &mut Connection,
    product_id: &str,
    input: UpdateProductInput,
) -> Result<Value, DomainError> {
    let tx = conn.transaction()?;
    let existing = tx
        .query_row(
            "SELECT name, category, retail_price_centavos, unit_cost_centavos, default_shelf_life_hours, accent_color, image_url
             FROM products WHERE id = ?1 AND is_active = 1",
            params![product_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, Option<String>>(6)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| DomainError::new("Menu item not found.", 404, "PRODUCT_NOT_FOUND"))?;

    let next_name = match input.name {
        Some(n) => {
            let t = n.trim().to_string();
            if t.len() < 2 {
                return Err(DomainError::new(
                    "Item name must be at least 2 characters.",
                    400,
                    "INVALID_NAME",
                ));
            }
            t
        }
        None => existing.0,
    };
    let category = existing.1;
    let next_price = input.retail_price_centavos.unwrap_or(existing.2);
    if next_price <= 0 {
        return Err(DomainError::new(
            "Retail price must be greater than zero.",
            400,
            "INVALID_PRICE",
        ));
    }
    let mut next_cost = input.unit_cost_centavos.unwrap_or(existing.3);
    if next_cost < 0 {
        return Err(DomainError::new(
            "Unit cost cannot be negative.",
            400,
            "INVALID_COST",
        ));
    }
    let next_shelf = input
        .default_shelf_life_hours
        .unwrap_or(existing.4)
        .clamp(1, 72);
    let next_accent = input
        .accent_color
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or(existing.5);
    let next_image_url = match input.image_url {
        Some(opt) => opt,
        None => existing.6,
    };

    if category == "combo_box" {
        if let Some(comps) = input.components {
            if comps.is_empty() {
                return Err(DomainError::new(
                    "Combo box must include at least one single crepe roll component.",
                    400,
                    "MISSING_COMPONENTS",
                ));
            }
            let mut merged: HashMap<String, i64> = HashMap::new();
            for c in comps {
                *merged.entry(c.component_product_id).or_insert(0) += c.required_qty.max(1);
            }
            let mut computed_cost: i64 = 0;
            for (comp_id, req_qty) in &merged {
                let row = tx
                    .query_row(
                        "SELECT unit_cost_centavos, category FROM products WHERE id = ?1",
                        params![comp_id],
                        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
                    )
                    .optional()?;
                match row {
                    Some((ucost, cat)) if cat == "single_roll" => {
                        computed_cost += ucost * req_qty;
                    }
                    _ => {
                        return Err(DomainError::new(
                            "Combo components must be valid single crepe rolls.",
                            400,
                            "INVALID_COMPONENT",
                        ));
                    }
                }
            }
            next_cost = computed_cost;

            tx.execute(
                "DELETE FROM combo_components WHERE combo_product_id = ?1",
                params![product_id],
            )?;
            for (comp_id, req_qty) in &merged {
                tx.execute(
                    "INSERT INTO combo_components (combo_product_id, component_product_id, required_qty) VALUES (?1, ?2, ?3)",
                    params![product_id, comp_id, req_qty],
                )?;
            }
        }
    }

    tx.execute(
        "UPDATE products
         SET name = ?1, retail_price_centavos = ?2, unit_cost_centavos = ?3, default_shelf_life_hours = ?4, accent_color = ?5, image_url = ?6
         WHERE id = ?7",
        params![
            next_name,
            next_price,
            next_cost,
            next_shelf,
            next_accent,
            next_image_url,
            product_id
        ],
    )?;

    tx.commit()?;
    Ok(json!({ "ok": true, "id": product_id }))
}

pub fn delete_product(conn: &mut Connection, product_id: &str) -> Result<Value, DomainError> {
    let tx = conn.transaction()?;
    let exists: Option<String> = tx
        .query_row(
            "SELECT id FROM products WHERE id = ?1 AND is_active = 1",
            params![product_id],
            |r| r.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Err(DomainError::new(
            "Menu item not found.",
            404,
            "PRODUCT_NOT_FOUND",
        ));
    }
    tx.execute("UPDATE products SET is_active = 0 WHERE id = ?1", params![product_id])?;
    tx.commit()?;
    Ok(json!({ "ok": true, "id": product_id }))
}

pub fn simulate_terminal2_sale(
    conn: &mut Connection,
    product_id: &str,
) -> Result<Value, DomainError> {
    let prod = conn
        .query_row(
            "SELECT name, category FROM products WHERE id = ?1",
            params![product_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?;

    let (prod_name, prod_cat) = match prod {
        Some(p) if p.1 == "single_roll" => p,
        _ => {
            return Err(DomainError::new(
                "Select a single crepe roll SKU to simulate concurrent sale.",
                400,
                "INVALID_SKU",
            ));
        }
    };

    let avail: i64 = conn.query_row(
        "SELECT COALESCE(SUM(walk_in_remaining), 0) FROM production_batches WHERE product_id = ?1 AND expires_at > ?2",
        params![product_id, now_iso()],
        |r| r.get(0),
    )?;

    if avail <= 0 {
        return Err(DomainError::new(
            format!("{prod_name} already has 0 walk-in stock."),
            400,
            "ALREADY_DEPLETED",
        ));
    }

    execute_pos_sale(
        conn,
        PosSalePayload {
            idempotency_key: format!("sim-term2-{}", new_uuid()),
            items: vec![ItemQty {
                product_id: product_id.to_string(),
                quantity: avail,
            }],
            payment_method: "cash".to_string(),
            payment_reference: None,
            customer_mobile: None,
            customer_name: None,
            redeem_free_roll_product_id: None,
            operator_name: "Terminal 2 (Simulated Concurrent Sale)".to_string(),
        },
    )
}

pub fn create_kitchen_batch_run(
    conn: &mut Connection,
    input: KitchenBatchRunInput,
) -> Result<Value, DomainError> {
    if input.entries.is_empty() {
        return Err(DomainError::new(
            "Add at least one flavor to the kitchen production run.",
            400,
            "EMPTY_RUN",
        ));
    }

    let tx = conn.transaction()?;
    let prepared_at = now_iso();
    let date_stamp = Utc::now().format("%m%d").to_string();
    let mut base_count: i64 =
        tx.query_row("SELECT COUNT(*) FROM production_batches", [], |r| r.get(0))?;

    let mut created_batches: Vec<Value> = Vec::new();
    let mut total_cost_centavos: i64 = 0;
    let mut total_rolls: i64 = 0;
    let mut total_walkin: i64 = 0;
    let mut total_online: i64 = 0;

    for item in &input.entries {
        let prod = tx
            .query_row(
                "SELECT id, name, category, unit_cost_centavos FROM products WHERE id = ?1",
                params![item.product_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                    ))
                },
            )
            .optional()?;
        let (prod_id, prod_name, prod_cat, default_cost) = match prod {
            Some(p) if p.2 == "single_roll" => p,
            _ => {
                return Err(DomainError::new(
                    format!("Invalid crepe roll SKU in kitchen run: {}", item.product_id),
                    400,
                    "INVALID_BATCH_SKU",
                ));
            }
        };

        let qty = item.walk_in_allocated + item.online_allocated;
        if qty <= 0 {
            continue;
        }

        base_count += 1;
        let batch_code = format!("KCH-{date_stamp}-{base_count:02}");
        let id = new_uuid();
        let unit_cost = item.unit_cost_centavos.unwrap_or(default_cost);
        let expires_at = iso_offset_ms(item.shelf_life_hours * 3_600_000);
        let note_parts: Vec<&str> = [
            Some(input.run_label.trim()).filter(|s| !s.is_empty()),
            item.notes.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        ]
        .into_iter()
        .flatten()
        .collect();
        let note_text = if note_parts.is_empty() {
            None
        } else {
            Some(note_parts.join(" — "))
        };

        tx.execute(
            "INSERT INTO production_batches (
              id, batch_code, product_id, prepared_at, expires_at,
              initial_quantity, walk_in_allocated, online_allocated,
              walk_in_remaining, online_remaining, spoiled_quantity, unit_cost_centavos, notes
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, ?11, ?12)",
            params![
                id,
                batch_code,
                prod_id,
                prepared_at,
                expires_at,
                qty,
                item.walk_in_allocated,
                item.online_allocated,
                item.walk_in_allocated,
                item.online_allocated,
                unit_cost,
                note_text
            ],
        )?;

        total_cost_centavos += qty * unit_cost;
        total_rolls += qty;
        total_walkin += item.walk_in_allocated;
        total_online += item.online_allocated;
        created_batches.push(json!({
            "id": id,
            "batchCode": batch_code,
            "productName": prod_name,
            "totalQty": qty
        }));
    }

    if created_batches.is_empty() || total_rolls <= 0 {
        return Err(DomainError::new(
            "Enter at least 1 roll across your kitchen batch sheet.",
            400,
            "EMPTY_RUN",
        ));
    }

    let run_ref = format!("RUN-{date_stamp}-{base_count:02}");
    let journal = write_balanced_journal(
        &tx,
        "batch_production_capitalization",
        &run_ref,
        &format!(
            "Kitchen Lead Run ({}): {} flavor batches, {total_rolls} rolls ({total_walkin} walk-in / {total_online} online)",
            input.run_label.trim(),
            created_batches.len()
        ),
        if input.operator_name.trim().is_empty() {
            "Kitchen Lead — Chiller"
        } else {
            input.operator_name.trim()
        },
        &format!("kitchen-run-{}", new_uuid()),
        vec![
            RawJournalLine {
                account_code: "1200".into(),
                debit_centavos: total_cost_centavos,
                credit_centavos: 0,
                memo: format!(
                    "Chilled kitchen batch run {run_ref} ({total_rolls} rolls across {} flavors)",
                    created_batches.len()
                ),
            },
            RawJournalLine {
                account_code: "3010".into(),
                debit_centavos: 0,
                credit_centavos: total_cost_centavos,
                memo: format!("Kitchen production clearing ({run_ref})"),
            },
        ],
        Some(prepared_at),
    )?;

    tx.commit()?;
    Ok(json!({
        "runRef": run_ref,
        "totalRolls": total_rolls,
        "totalWalkIn": total_walkin,
        "totalOnline": total_online,
        "totalCostCentavos": total_cost_centavos,
        "batches": created_batches,
        "journal": journal
    }))
}

fn query_table_as_json(conn: &Connection, sql: &str) -> Result<Vec<Value>, DomainError> {
    let mut stmt = conn.prepare(sql)?;
    let col_names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let rows = stmt.query_map([], |row| {
        let mut map = Map::new();
        for (i, name) in col_names.iter().enumerate() {
            let val = match row.get_ref(i)? {
                rusqlite::types::ValueRef::Null => Value::Null,
                rusqlite::types::ValueRef::Integer(n) => json!(n),
                rusqlite::types::ValueRef::Real(f) => json!(f),
                rusqlite::types::ValueRef::Text(t) => {
                    Value::String(String::from_utf8_lossy(t).into_owned())
                }
                rusqlite::types::ValueRef::Blob(_) => Value::Null,
            };
            map.insert(name.clone(), val);
        }
        Ok(Value::Object(map))
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn export_full_database_backup(
    conn: &Connection,
    exported_by: &str,
) -> Result<FullBackupBundle, DomainError> {
    let snap = get_store_snapshot(conn)?;
    Ok(FullBackupBundle {
        schema_version: "dreamrolls-backup-v1".into(),
        exported_at: now_iso(),
        store_name: "Dream Rolls — Sta. Mesa, Manila".into(),
        exported_by: exported_by.to_string(),
        integrity: Some(BackupIntegrity {
            total_debits_centavos: snap.trial_balance.total_debits_centavos,
            total_credits_centavos: snap.trial_balance.total_credits_centavos,
            is_balanced: snap.trial_balance.is_balanced,
        }),
        tables: BackupTables {
            accounts: query_table_as_json(conn, "SELECT * FROM accounts ORDER BY code ASC")?,
            products: query_table_as_json(conn, "SELECT * FROM products ORDER BY rowid ASC")?,
            combo_components: query_table_as_json(conn, "SELECT * FROM combo_components")?,
            production_batches: query_table_as_json(
                conn,
                "SELECT * FROM production_batches ORDER BY prepared_at ASC",
            )?,
            customers: query_table_as_json(conn, "SELECT * FROM customers ORDER BY created_at ASC")?,
            journal_entries: query_table_as_json(
                conn,
                "SELECT * FROM journal_entries ORDER BY created_at ASC",
            )?,
            journal_lines: query_table_as_json(conn, "SELECT * FROM journal_lines ORDER BY rowid ASC")?,
            loyalty_events: query_table_as_json(
                conn,
                "SELECT * FROM loyalty_events ORDER BY created_at ASC",
            )?,
            preorders: query_table_as_json(conn, "SELECT * FROM preorders ORDER BY created_at ASC")?,
            idempotency_receipts: query_table_as_json(
                conn,
                "SELECT * FROM idempotency_receipts ORDER BY created_at ASC",
            )?,
        },
    })
}

fn val_str(obj: &Value, key: &str) -> String {
    match obj.get(key) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    }
}

fn val_opt_str(obj: &Value, key: &str) -> Option<String> {
    match obj.get(key) {
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

fn val_i64(obj: &Value, key: &str, default: i64) -> i64 {
    obj.get(key)
        .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))
        .unwrap_or(default)
}

pub fn import_full_database_backup(
    conn: &mut Connection,
    bundle: FullBackupBundle,
) -> Result<Value, DomainError> {
    if bundle.schema_version != "dreamrolls-backup-v1" {
        return Err(DomainError::new(
            "Unsupported or malformed Dream Rolls backup JSON file.",
            400,
            "INVALID_BACKUP",
        ));
    }

    let t = &bundle.tables;
    if t.accounts.is_empty() || t.products.is_empty() {
        return Err(DomainError::new(
            "Backup JSON is missing required Chart of Accounts or Products catalog.",
            400,
            "INCOMPLETE_BACKUP",
        ));
    }

    let mut entry_totals: HashMap<String, (i64, i64)> = HashMap::new();
    for line in &t.journal_lines {
        let d = val_i64(line, "debit_centavos", -1);
        let c = val_i64(line, "credit_centavos", -1);
        if d < 0 || c < 0 {
            return Err(DomainError::new(
                "Backup rejected: journal line contains non-integer centavo values.",
                400,
                "CENTAVO_VIOLATION",
            ));
        }
        let eid = val_str(line, "journal_entry_id");
        let entry = entry_totals.entry(eid).or_insert((0, 0));
        entry.0 += d;
        entry.1 += c;
    }
    for (eid, (d, c)) in &entry_totals {
        if d != c || *d <= 0 {
            return Err(DomainError::new(
                format!("Backup rejected: journal entry {eid} is unbalanced (Debits={d}c, Credits={c}c)."),
                400,
                "UNBALANCED_BACKUP",
            ));
        }
    }

    let tx = conn.transaction()?;
    tx.execute_batch(
        "
        DROP TRIGGER IF EXISTS trg_immutable_journal_entries_upd;
        DROP TRIGGER IF EXISTS trg_immutable_journal_entries_del;
        DROP TRIGGER IF EXISTS trg_immutable_journal_lines_upd;
        DROP TRIGGER IF EXISTS trg_immutable_journal_lines_del;
        DELETE FROM idempotency_receipts;
        DELETE FROM loyalty_events;
        DELETE FROM preorders;
        DELETE FROM journal_lines;
        DELETE FROM journal_entries;
        DELETE FROM production_batches;
        DELETE FROM combo_components;
        DELETE FROM customers;
        DELETE FROM products;
        DELETE FROM accounts;
        ",
    )?;

    for r in &t.accounts {
        tx.execute(
            "INSERT INTO accounts (code, name, type, normal_balance) VALUES (?1, ?2, ?3, ?4)",
            params![
                val_str(r, "code"),
                val_str(r, "name"),
                val_str(r, "type"),
                val_str(r, "normal_balance")
            ],
        )?;
    }

    for r in &t.products {
        let is_active = match r.get("is_active") {
            Some(Value::Bool(false)) => 0_i64,
            Some(Value::Number(n)) if n.as_i64() == Some(0) => 0_i64,
            _ => 1_i64,
        };
        let vkey = val_opt_str(r, "visual_key").unwrap_or_else(|| "custom_roll".into());
        let accent = val_opt_str(r, "accent_color").unwrap_or_else(|| "#9E1B24".into());
        tx.execute(
            "INSERT INTO products (id, sku, name, category, retail_price_centavos, unit_cost_centavos, default_shelf_life_hours, image_url, visual_key, accent_color, is_active)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                val_str(r, "id"),
                val_str(r, "sku"),
                val_str(r, "name"),
                val_str(r, "category"),
                val_i64(r, "retail_price_centavos", 1),
                val_i64(r, "unit_cost_centavos", 0),
                val_i64(r, "default_shelf_life_hours", 24),
                val_opt_str(r, "image_url"),
                vkey,
                accent,
                is_active
            ],
        )?;
    }

    for r in &t.combo_components {
        tx.execute(
            "INSERT INTO combo_components (combo_product_id, component_product_id, required_qty) VALUES (?1, ?2, ?3)",
            params![
                val_str(r, "combo_product_id"),
                val_str(r, "component_product_id"),
                val_i64(r, "required_qty", 1)
            ],
        )?;
    }

    for r in &t.production_batches {
        tx.execute(
            "INSERT INTO production_batches (
              id, batch_code, product_id, prepared_at, expires_at,
              initial_quantity, walk_in_allocated, online_allocated,
              walk_in_remaining, online_remaining, spoiled_quantity, unit_cost_centavos, notes
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                val_str(r, "id"),
                val_str(r, "batch_code"),
                val_str(r, "product_id"),
                val_str(r, "prepared_at"),
                val_str(r, "expires_at"),
                val_i64(r, "initial_quantity", 1),
                val_i64(r, "walk_in_allocated", 0),
                val_i64(r, "online_allocated", 0),
                val_i64(r, "walk_in_remaining", 0),
                val_i64(r, "online_remaining", 0),
                val_i64(r, "spoiled_quantity", 0),
                val_i64(r, "unit_cost_centavos", 0),
                val_opt_str(r, "notes")
            ],
        )?;
    }

    for r in &t.customers {
        tx.execute(
            "INSERT INTO customers (id, mobile, name, stamp_count, lifetime_rolls, free_rolls_redeemed, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                val_str(r, "id"),
                val_str(r, "mobile"),
                val_str(r, "name"),
                val_i64(r, "stamp_count", 0),
                val_i64(r, "lifetime_rolls", 0),
                val_i64(r, "free_rolls_redeemed", 0),
                val_str(r, "created_at"),
                val_str(r, "updated_at")
            ],
        )?;
    }

    for r in &t.journal_entries {
        tx.execute(
            "INSERT INTO journal_entries (id, entry_number, event_type, reference_code, description, operator_name, idempotency_key, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                val_str(r, "id"),
                val_str(r, "entry_number"),
                val_str(r, "event_type"),
                val_str(r, "reference_code"),
                val_str(r, "description"),
                val_str(r, "operator_name"),
                val_str(r, "idempotency_key"),
                val_str(r, "created_at")
            ],
        )?;
    }

    for r in &t.journal_lines {
        tx.execute(
            "INSERT INTO journal_lines (id, journal_entry_id, account_code, debit_centavos, credit_centavos, memo)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                val_str(r, "id"),
                val_str(r, "journal_entry_id"),
                val_str(r, "account_code"),
                val_i64(r, "debit_centavos", 0),
                val_i64(r, "credit_centavos", 0),
                val_str(r, "memo")
            ],
        )?;
    }

    for r in &t.loyalty_events {
        tx.execute(
            "INSERT INTO loyalty_events (id, customer_id, journal_entry_id, delta_stamps, event_type, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                val_str(r, "id"),
                val_str(r, "customer_id"),
                val_str(r, "journal_entry_id"),
                val_i64(r, "delta_stamps", 0),
                val_str(r, "event_type"),
                val_str(r, "created_at")
            ],
        )?;
    }

    for r in &t.preorders {
        let items_json = match r.get("items_json") {
            Some(Value::String(s)) => s.clone(),
            Some(other) => other.to_string(),
            None => "[]".into(),
        };
        let window =
            val_opt_str(r, "pickup_window").unwrap_or_else(|| "Same Day Chilled Pickup".into());
        tx.execute(
            "INSERT INTO preorders (
              id, qr_code, customer_name, customer_mobile, channel,
              payment_provider, payment_reference, total_centavos, total_cost_centavos,
              items_json, status, unearned_journal_id, clearing_journal_id, created_at, picked_up_at, pickup_window
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                val_str(r, "id"),
                val_str(r, "qr_code"),
                val_str(r, "customer_name"),
                val_str(r, "customer_mobile"),
                val_str(r, "channel"),
                val_str(r, "payment_provider"),
                val_str(r, "payment_reference"),
                val_i64(r, "total_centavos", 1),
                val_i64(r, "total_cost_centavos", 0),
                items_json,
                val_str(r, "status"),
                val_str(r, "unearned_journal_id"),
                val_opt_str(r, "clearing_journal_id"),
                val_str(r, "created_at"),
                val_opt_str(r, "picked_up_at"),
                window
            ],
        )?;
    }

    for r in &t.idempotency_receipts {
        let resp_json = match r.get("response_json") {
            Some(Value::String(s)) => s.clone(),
            Some(other) => other.to_string(),
            None => "{}".into(),
        };
        tx.execute(
            "INSERT INTO idempotency_receipts (idempotency_key, response_json, created_at) VALUES (?1, ?2, ?3)",
            params![
                val_str(r, "idempotency_key"),
                resp_json,
                val_str(r, "created_at")
            ],
        )?;
    }

    let fk_err_count: usize = {
        let mut stmt = tx.prepare("PRAGMA foreign_key_check")?;
        let mut rows = stmt.query([])?;
        let mut count = 0;
        while rows.next()?.is_some() {
            count += 1;
        }
        count
    };
    if fk_err_count > 0 {
        return Err(DomainError::new(
            "Backup failed relational foreign-key integrity check.",
            400,
            "FK_INTEGRITY_ERROR",
        ));
    }

    tx.execute_batch(IMMUTABILITY_TRIGGERS_SQL)?;
    tx.commit()?;

    Ok(json!({
        "products": t.products.len(),
        "batches": t.production_batches.len(),
        "customers": t.customers.len(),
        "preorders": t.preorders.len(),
        "journals": t.journal_entries.len(),
    }))
}

pub fn reset_store_transactions(conn: &mut Connection) -> Result<Value, DomainError> {
    let tx = conn.transaction()?;
    tx.execute_batch(
        "
        DROP TRIGGER IF EXISTS trg_immutable_journal_entries_upd;
        DROP TRIGGER IF EXISTS trg_immutable_journal_entries_del;
        DROP TRIGGER IF EXISTS trg_immutable_journal_lines_upd;
        DROP TRIGGER IF EXISTS trg_immutable_journal_lines_del;
        DELETE FROM idempotency_receipts;
        DELETE FROM loyalty_events;
        DELETE FROM preorders;
        DELETE FROM journal_lines;
        DELETE FROM journal_entries;
        DELETE FROM production_batches;
        DELETE FROM customers;
        ",
    )?;
    tx.execute_batch(IMMUTABILITY_TRIGGERS_SQL)?;
    tx.commit()?;
    Ok(json!({ "ok": true }))
}
