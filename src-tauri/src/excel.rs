use base64::Engine;
use rust_xlsxwriter::{Format, Image, Workbook};

use crate::models::{ChartPngBundle, DomainError, StoreSnapshot};

fn decode_png_data_url(data_url: &str) -> Option<Vec<u8>> {
    let b64 = data_url.strip_prefix("data:image/png;base64,")?;
    base64::engine::general_purpose::STANDARD.decode(b64).ok()
}

pub fn generate_excel_workbook(
    snapshot: &StoreSnapshot,
    charts: &ChartPngBundle,
) -> Result<Vec<u8>, DomainError> {
    let mut wb = Workbook::new();

    let header_fmt = Format::new().set_bold();
    let peso_fmt = Format::new().set_num_format("₱#,##0.00");

    // Sheet 1: Executive Summary & Charts
    {
        let ws = wb.add_worksheet();
        ws.set_name("Executive Summary")
            .map_err(|e| DomainError::new(e.to_string(), 500, "EXCEL_ERROR"))?;
        ws.set_column_width(0, 32).ok();
        ws.set_column_width(1, 22).ok();

        ws.write_string_with_format(0, 0, "Dream Rolls POS & Ledger — Analytics Export", &header_fmt)
            .ok();
        ws.write_string(1, 0, "Generated At").ok();
        ws.write_string(1, 1, &snapshot.server_time).ok();

        ws.write_string_with_format(3, 0, "Metric", &header_fmt).ok();
        ws.write_string_with_format(3, 1, "Value", &header_fmt).ok();

        let total_walkin: i64 = snapshot.batches.iter().map(|b| b.walk_in_remaining).sum();
        let total_online: i64 = snapshot.batches.iter().map(|b| b.online_remaining).sum();
        let total_spoiled: i64 = snapshot.batches.iter().map(|b| b.spoiled_quantity).sum();

        ws.write_string(4, 0, "Total Debits (PHP)").ok();
        ws.write_number_with_format(
            4,
            1,
            snapshot.trial_balance.total_debits_centavos as f64 / 100.0,
            &peso_fmt,
        )
        .ok();

        ws.write_string(5, 0, "Total Credits (PHP)").ok();
        ws.write_number_with_format(
            5,
            1,
            snapshot.trial_balance.total_credits_centavos as f64 / 100.0,
            &peso_fmt,
        )
        .ok();

        ws.write_string(6, 0, "Trial Balance Status").ok();
        ws.write_string(
            6,
            1,
            if snapshot.trial_balance.is_balanced {
                "BALANCED (0 variance)"
            } else {
                "OUT OF BALANCE"
            },
        )
        .ok();

        ws.write_string(7, 0, "Active SKUs").ok();
        ws.write_number(7, 1, snapshot.products.len() as f64).ok();

        ws.write_string(8, 0, "Walk-In Units Remaining").ok();
        ws.write_number(8, 1, total_walkin as f64).ok();

        ws.write_string(9, 0, "Online Pool Units Remaining").ok();
        ws.write_number(9, 1, total_online as f64).ok();

        ws.write_string(10, 0, "Total Spoiled Units").ok();
        ws.write_number(10, 1, total_spoiled as f64).ok();

        let mut chart_row: u32 = 12;
        for maybe_png in [
            charts.inventory_png.as_deref(),
            charts.financial_png.as_deref(),
            charts.shelf_life_png.as_deref(),
        ] {
            if let Some(url) = maybe_png {
                if let Some(bytes) = decode_png_data_url(url) {
                    if let Ok(img) = Image::new_from_buffer(&bytes) {
                        let _ = ws.insert_image(chart_row, 0, &img);
                        chart_row += 22;
                    }
                }
            }
        }
    }

    // Sheet 2: Trial Balance
    {
        let ws = wb.add_worksheet();
        ws.set_name("Trial Balance").ok();
        for (col, title) in [
            (0, "Code"),
            (1, "Account Name"),
            (2, "Type"),
            (3, "Normal Balance"),
            (4, "Debits (PHP)"),
            (5, "Credits (PHP)"),
            (6, "Net Balance (PHP)"),
        ] {
            ws.write_string_with_format(0, col, title, &header_fmt).ok();
        }
        ws.set_column_width(1, 34).ok();
        for (i, acct) in snapshot.accounts.iter().enumerate() {
            let r = (i + 1) as u32;
            ws.write_string(r, 0, &acct.code).ok();
            ws.write_string(r, 1, &acct.name).ok();
            ws.write_string(r, 2, &acct.account_type).ok();
            ws.write_string(r, 3, &acct.normal_balance).ok();
            ws.write_number_with_format(r, 4, acct.debit_total_centavos as f64 / 100.0, &peso_fmt)
                .ok();
            ws.write_number_with_format(r, 5, acct.credit_total_centavos as f64 / 100.0, &peso_fmt)
                .ok();
            ws.write_number_with_format(r, 6, acct.balance_centavos as f64 / 100.0, &peso_fmt)
                .ok();
        }
    }

    // Sheet 3: Inventory & Batches
    {
        let ws = wb.add_worksheet();
        ws.set_name("Inventory & Batches").ok();
        for (col, title) in [
            (0, "Batch Code"),
            (1, "Product ID"),
            (2, "Prepared At"),
            (3, "Expires At"),
            (4, "Initial Qty"),
            (5, "Walk-In Rem"),
            (6, "Online Rem"),
            (7, "Spoiled"),
            (8, "Unit Cost (PHP)"),
            (9, "Notes"),
        ] {
            ws.write_string_with_format(0, col, title, &header_fmt).ok();
        }
        for (i, b) in snapshot.batches.iter().enumerate() {
            let r = (i + 1) as u32;
            ws.write_string(r, 0, &b.batch_code).ok();
            ws.write_string(r, 1, &b.product_id).ok();
            ws.write_string(r, 2, &b.prepared_at).ok();
            ws.write_string(r, 3, &b.expires_at).ok();
            ws.write_number(r, 4, b.initial_quantity as f64).ok();
            ws.write_number(r, 5, b.walk_in_remaining as f64).ok();
            ws.write_number(r, 6, b.online_remaining as f64).ok();
            ws.write_number(r, 7, b.spoiled_quantity as f64).ok();
            ws.write_number_with_format(r, 8, b.unit_cost_centavos as f64 / 100.0, &peso_fmt)
                .ok();
            ws.write_string(r, 9, b.notes.as_deref().unwrap_or("")).ok();
        }
    }

    // Sheet 4: Journal Ledger
    {
        let ws = wb.add_worksheet();
        ws.set_name("Journal Ledger").ok();
        for (col, title) in [
            (0, "Entry #"),
            (1, "Timestamp"),
            (2, "Event Type"),
            (3, "Reference"),
            (4, "Account Code"),
            (5, "Account Name"),
            (6, "Debit (PHP)"),
            (7, "Credit (PHP)"),
            (8, "Memo"),
        ] {
            ws.write_string_with_format(0, col, title, &header_fmt).ok();
        }
        let mut r: u32 = 1;
        for je in &snapshot.journals {
            for l in &je.lines {
                ws.write_string(r, 0, &je.entry_number).ok();
                ws.write_string(r, 1, &je.created_at).ok();
                ws.write_string(r, 2, &je.event_type).ok();
                ws.write_string(r, 3, &je.reference_code).ok();
                ws.write_string(r, 4, &l.account_code).ok();
                ws.write_string(r, 5, &l.account_name).ok();
                ws.write_number_with_format(r, 6, l.debit_centavos as f64 / 100.0, &peso_fmt)
                    .ok();
                ws.write_number_with_format(r, 7, l.credit_centavos as f64 / 100.0, &peso_fmt)
                    .ok();
                ws.write_string(r, 8, &l.memo).ok();
                r += 1;
            }
        }
    }

    // Sheet 5: Pre-Orders & Loyalty
    {
        let ws = wb.add_worksheet();
        ws.set_name("Pre-Orders & Loyalty").ok();
        for (col, title) in [
            (0, "QR Code"),
            (1, "Customer"),
            (2, "Mobile"),
            (3, "Channel"),
            (4, "Provider"),
            (5, "Payment Ref"),
            (6, "Total (PHP)"),
            (7, "Status"),
            (8, "Pickup Window"),
        ] {
            ws.write_string_with_format(0, col, title, &header_fmt).ok();
        }
        for (i, po) in snapshot.preorders.iter().enumerate() {
            let r = (i + 1) as u32;
            ws.write_string(r, 0, &po.qr_code).ok();
            ws.write_string(r, 1, &po.customer_name).ok();
            ws.write_string(r, 2, &po.customer_mobile).ok();
            ws.write_string(r, 3, &po.channel).ok();
            ws.write_string(r, 4, &po.payment_provider).ok();
            ws.write_string(r, 5, &po.payment_reference).ok();
            ws.write_number_with_format(r, 6, po.total_centavos as f64 / 100.0, &peso_fmt)
                .ok();
            ws.write_string(r, 7, &po.status).ok();
            ws.write_string(r, 8, &po.pickup_window).ok();
        }
    }

    wb.save_to_buffer()
        .map_err(|e| DomainError::new(format!("Excel generation failed: {e}"), 500, "EXCEL_ERROR"))
}
