import ExcelJS from 'exceljs';
import {
  computeEffectiveStock,
  getShelfLifeStatus,
  type StoreSnapshot,
} from '../src/shared/types.ts';

export interface ChartPngBundle {
  inventoryPng?: string;
  financialPng?: string;
  shelfLifePng?: string;
}

/**
 * Neutralize Excel formula injection for any untrusted string cells.
 */
function safeCellText(val: string | null | undefined): string {
  const s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) {
    return `'${s}`;
  }
  return s;
}

function stripDataUrlPrefix(dataUrl: string): string {
  const idx = dataUrl.indexOf(',');
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
}

function styleHeaderRow(row: ExcelJS.Row) {
  row.height = 24;
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10, name: 'Calibri' };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF9E1B24' }, // Dream Rolls Cherry Red
    };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
    cell.border = {
      bottom: { style: 'thin', color: { argb: 'FF82141C' } },
    };
  });
}

export async function generateDreamRollsExcelBuffer(
  snapshot: StoreSnapshot,
  charts: ChartPngBundle = {}
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Dream Rolls POS & Ledger — Sta. Mesa, Manila';
  wb.created = new Date();
  wb.modified = new Date();

  const nowMs = Date.now();
  const effective = computeEffectiveStock(snapshot.products, snapshot.batches, nowMs);
  const productMap = new Map(snapshot.products.map((p) => [p.id, p]));
  const singleRolls = snapshot.products.filter((p) => p.category === 'single_roll');

  // =========================================================================
  // SHEET 1: Executive Charts & KPIs (Visual Graphs Embedded Directly in Excel!)
  // =========================================================================
  const dash = wb.addWorksheet('Executive Charts & KPIs', {
    views: [{ showGridLines: true }],
  });

  dash.columns = [
    { width: 30 },
    { width: 20 },
    { width: 20 },
    { width: 20 },
    { width: 20 },
    { width: 20 },
    { width: 20 },
  ];

  // Brand Banner
  dash.mergeCells('A1:G1');
  const titleCell = dash.getCell('A1');
  titleCell.value = 'dreamrolls — Sta. Mesa Storefront Analytics & Ledger Report';
  titleCell.font = { bold: true, size: 16, color: { argb: 'FF9E1B24' }, name: 'Georgia' };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFDF7' } };
  dash.getRow(1).height = 30;

  dash.mergeCells('A2:G2');
  const subCell = dash.getCell('A2');
  subCell.value = `Generated: ${new Date().toLocaleString('en-PH')}  |  Currency: Philippine Peso (PHP, exact centavos)  |  Trial Balance Variance: ₱${(snapshot.trialBalance.varianceCentavos / 100).toFixed(2)}`;
  subCell.font = { size: 10, color: { argb: 'FF4B77BE' }, bold: true };
  dash.getRow(2).height = 20;

  // KPI Summary Table
  const kpiHeader = dash.addRow(['Metric', 'Value', 'Account / Source', 'Notes']);
  styleHeaderRow(kpiHeader);

  const acctMap = new Map(snapshot.accounts.map((a) => [a.code, a]));
  const totalWalkIn = singleRolls.reduce((s, p) => s + (effective.walkIn[p.id] ?? 0), 0);
  const totalOnline = singleRolls.reduce((s, p) => s + (effective.online[p.id] ?? 0), 0);
  const salesRevPesos = (acctMap.get('4010')?.balanceCentavos ?? 0) / 100;
  const unearnedPesos = (acctMap.get('2050')?.balanceCentavos ?? 0) / 100;
  const cogsPesos = (acctMap.get('5010')?.balanceCentavos ?? 0) / 100;
  const promoPesos = (acctMap.get('6020')?.balanceCentavos ?? 0) / 100;
  const spoilagePesos = (acctMap.get('5020')?.balanceCentavos ?? 0) / 100;
  const inventoryPesos = (acctMap.get('1200')?.balanceCentavos ?? 0) / 100;

  const kpiRows: [string, number, string, string, boolean][] = [
    ['Realized Sales Revenue', salesRevPesos, '4010 Sales Revenue', 'Walk-in + cleared pickups + loyalty gross', true],
    ['Unearned Pre-Order Liability', unearnedPesos, '2050 Unearned Revenue', 'Pre-paid IG/FB/Web awaiting counter pickup', true],
    ['Finished Goods Inventory Value', inventoryPesos, '1200 Finished Goods', 'Active chilled batches at unit cost', true],
    ['Cost of Goods Sold (COGS)', cogsPesos, '5010 COGS', 'FEFO batch unit cost expensed', true],
    ['Loyalty Promo Expense', promoPesos, '6020 Marketing & Promo', 'Zero-void 8-stamp free roll redemptions', true],
    ['Shelf-Life Spoilage & Shrink', spoilagePesos, '5020 Spoilage Expense', 'Disposed expired chilled rolls', true],
    ['Unexpired Walk-In Counter Stock', totalWalkIn, 'Walk-In Pool', 'Available immediately on POS', false],
    ['Unexpired Online Pre-Order Stock', totalOnline, 'Online Pool', 'Protected for pre-paid social/web orders', false],
  ];

  for (const [metric, val, src, note, isCurrency] of kpiRows) {
    const r = dash.addRow([metric, val, src, note]);
    r.getCell(2).numFmt = isCurrency ? '"₱"#,##0.00' : '#,##0';
    r.getCell(2).font = { bold: true };
  }

  // Embed rendered PNG graphs directly into the Excel Executive Sheet!
  let nextChartRow = 13;
  if (charts.inventoryPng) {
    const imgId = wb.addImage({
      base64: stripDataUrlPrefix(charts.inventoryPng),
      extension: 'png',
    });
    dash.addImage(imgId, {
      tl: { col: 0, row: nextChartRow },
      ext: { width: 680, height: 340 },
    });
    nextChartRow += 19;
  }

  if (charts.financialPng) {
    const imgId = wb.addImage({
      base64: stripDataUrlPrefix(charts.financialPng),
      extension: 'png',
    });
    dash.addImage(imgId, {
      tl: { col: 0, row: nextChartRow },
      ext: { width: 680, height: 320 },
    });
    nextChartRow += 18;
  }

  if (charts.shelfLifePng) {
    const imgId = wb.addImage({
      base64: stripDataUrlPrefix(charts.shelfLifePng),
      extension: 'png',
    });
    dash.addImage(imgId, {
      tl: { col: 0, row: nextChartRow },
      ext: { width: 680, height: 300 },
    });
  }

  // =========================================================================
  // SHEET 2: Inventory & Stock Pools (With Live Excel SUM & Value Formulas)
  // =========================================================================
  const inv = wb.addWorksheet('Inventory & Stock Pools', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  inv.columns = [
    { header: 'SKU', key: 'sku', width: 16 },
    { header: 'Crepe Roll / Combo Name', key: 'name', width: 28 },
    { header: 'Category', key: 'category', width: 14 },
    { header: 'Retail Price (PHP)', key: 'retail', width: 18 },
    { header: 'Unit Cost (PHP)', key: 'cost', width: 16 },
    { header: 'Walk-In Stock', key: 'walkIn', width: 15 },
    { header: 'Online Stock', key: 'online', width: 15 },
    { header: 'Expired Unsold', key: 'expired', width: 15 },
    { header: 'Total Sellable', key: 'totalSellable', width: 15 },
    { header: 'Walk-In Retail Value (PHP)', key: 'walkInValue', width: 24 },
    { header: 'POS Status', key: 'status', width: 22 },
  ];
  styleHeaderRow(inv.getRow(1));

  snapshot.products.forEach((p, idx) => {
    const rowNum = idx + 2;
    const w = effective.walkIn[p.id] ?? 0;
    const o = effective.online[p.id] ?? 0;
    const exp = (effective.expiredWalkIn[p.id] ?? 0) + (effective.expiredOnline[p.id] ?? 0);
    const r = inv.addRow({
      sku: safeCellText(p.sku),
      name: safeCellText(p.name),
      category: p.category === 'combo_box' ? 'Combo Box' : 'Single Roll',
      retail: p.retailPriceCentavos / 100,
      cost: p.unitCostCentavos / 100,
      walkIn: w,
      online: o,
      expired: exp,
      totalSellable: { formula: `F${rowNum}+G${rowNum}` },
      walkInValue: { formula: `D${rowNum}*F${rowNum}` },
      status: w <= 0 ? 'AUTO-LOCKED (0 Walk-In)' : 'Active',
    });
    r.getCell('retail').numFmt = '"₱"#,##0.00';
    r.getCell('cost').numFmt = '"₱"#,##0.00';
    r.getCell('walkInValue').numFmt = '"₱"#,##0.00';
  });

  const lastInvRow = snapshot.products.length + 1;
  const invTotals = inv.addRow({
    sku: 'TOTALS',
    name: 'All Catalog Rows',
    walkIn: { formula: `SUM(F2:F${lastInvRow})` },
    online: { formula: `SUM(G2:G${lastInvRow})` },
    expired: { formula: `SUM(H2:H${lastInvRow})` },
    totalSellable: { formula: `SUM(I2:I${lastInvRow})` },
    walkInValue: { formula: `SUM(J2:J${lastInvRow})` },
  });
  invTotals.font = { bold: true };
  invTotals.getCell('walkInValue').numFmt = '"₱"#,##0.00';

  // =========================================================================
  // SHEET 3: Chilled Shelf Life (FEFO Batches)
  // =========================================================================
  const shelf = wb.addWorksheet('Chilled Shelf Life (FEFO)', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  shelf.columns = [
    { header: 'Batch Code', key: 'code', width: 16 },
    { header: 'Crepe Roll Flavor', key: 'flavor', width: 26 },
    { header: 'Freshness Tier', key: 'tier', width: 18 },
    { header: 'Time Remaining', key: 'remainingTime', width: 18 },
    { header: 'Prepared At', key: 'preparedAt', width: 22 },
    { header: 'Expires At', key: 'expiresAt', width: 22 },
    { header: 'Walk-In Rem', key: 'walkIn', width: 13 },
    { header: 'Online Rem', key: 'online', width: 13 },
    { header: 'Spoiled Qty', key: 'spoiled', width: 13 },
    { header: 'Unit Cost (PHP)', key: 'cost', width: 16 },
    { header: 'Remaining Cost Value', key: 'remValue', width: 20 },
    { header: 'Notes', key: 'notes', width: 32 },
  ];
  styleHeaderRow(shelf.getRow(1));

  const sortedBatches = [...snapshot.batches].sort(
    (a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime()
  );

  sortedBatches.forEach((b, idx) => {
    const rowNum = idx + 2;
    const st = getShelfLifeStatus(b.expiresAt, nowMs);
    const prod = productMap.get(b.productId);
    const r = shelf.addRow({
      code: safeCellText(b.batchCode),
      flavor: safeCellText(prod?.name ?? b.productId),
      tier: st.label,
      remainingTime: st.formattedRemaining,
      preparedAt: new Date(b.preparedAt).toLocaleString('en-PH'),
      expiresAt: new Date(b.expiresAt).toLocaleString('en-PH'),
      walkIn: b.walkInRemaining,
      online: b.onlineRemaining,
      spoiled: b.spoiledQuantity,
      cost: b.unitCostCentavos / 100,
      remValue: { formula: `(G${rowNum}+H${rowNum})*J${rowNum}` },
      notes: safeCellText(b.notes ?? ''),
    });
    r.getCell('cost').numFmt = '"₱"#,##0.00';
    r.getCell('remValue').numFmt = '"₱"#,##0.00';
  });

  // =========================================================================
  // SHEET 4: Double-Entry Ledger & Trial Balance
  // =========================================================================
  const ledger = wb.addWorksheet('Ledger & Trial Balance', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  ledger.columns = [
    { header: 'Entry #', key: 'entry', width: 16 },
    { header: 'Timestamp', key: 'time', width: 22 },
    { header: 'Event Type', key: 'event', width: 24 },
    { header: 'Ref Code', key: 'ref', width: 18 },
    { header: 'Account Code', key: 'acctCode', width: 14 },
    { header: 'Account Name', key: 'acctName', width: 30 },
    { header: 'Debit (PHP)', key: 'debit', width: 16 },
    { header: 'Credit (PHP)', key: 'credit', width: 16 },
    { header: 'Debit (Centavos)', key: 'debitC', width: 16 },
    { header: 'Credit (Centavos)', key: 'creditC', width: 16 },
    { header: 'Operator', key: 'operator', width: 22 },
    { header: 'Memo', key: 'memo', width: 40 },
  ];
  styleHeaderRow(ledger.getRow(1));

  let ledgerRowCount = 1;
  for (const je of snapshot.journals) {
    for (const line of je.lines) {
      ledgerRowCount += 1;
      const r = ledger.addRow({
        entry: safeCellText(je.entryNumber),
        time: new Date(je.createdAt).toLocaleString('en-PH'),
        event: safeCellText(je.eventType),
        ref: safeCellText(je.referenceCode),
        acctCode: safeCellText(line.accountCode),
        acctName: safeCellText(line.accountName),
        debit: line.debitCentavos / 100,
        credit: line.creditCentavos / 100,
        debitC: line.debitCentavos,
        creditC: line.creditCentavos,
        operator: safeCellText(je.operatorName),
        memo: safeCellText(line.memo),
      });
      r.getCell('debit').numFmt = '"₱"#,##0.00';
      r.getCell('credit').numFmt = '"₱"#,##0.00';
    }
  }

  const trialRow = ledger.addRow({
    entry: 'TRIAL BALANCE',
    acctName: 'Zero-Sum Double-Entry Verification',
    debit: { formula: `SUM(G2:G${ledgerRowCount})` },
    credit: { formula: `SUM(H2:H${ledgerRowCount})` },
    debitC: { formula: `SUM(I2:I${ledgerRowCount})` },
    creditC: { formula: `SUM(J2:J${ledgerRowCount})` },
    memo: { formula: `IF(I${ledgerRowCount + 1}=J${ledgerRowCount + 1},"BALANCED (0.00 VARIANCE)","IMBALANCE")` },
  });
  trialRow.font = { bold: true };
  trialRow.getCell('debit').numFmt = '"₱"#,##0.00';
  trialRow.getCell('credit').numFmt = '"₱"#,##0.00';

  // =========================================================================
  // SHEET 5: Pre-Orders & Digital Loyalty
  // =========================================================================
  const crm = wb.addWorksheet('Pre-Orders & Loyalty', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  crm.columns = [
    { header: 'QR Code', key: 'qr', width: 16 },
    { header: 'Customer Name', key: 'name', width: 24 },
    { header: 'Mobile (11-digit)', key: 'mobile', width: 16 },
    { header: 'Channel', key: 'channel', width: 16 },
    { header: 'Provider', key: 'provider', width: 12 },
    { header: 'Payment Reference', key: 'ref', width: 20 },
    { header: 'Status', key: 'status', width: 22 },
    { header: 'Total (PHP)', key: 'total', width: 16 },
    { header: 'Pickup Window', key: 'window', width: 22 },
  ];
  styleHeaderRow(crm.getRow(1));

  for (const po of snapshot.preorders) {
    const r = crm.addRow({
      qr: safeCellText(po.qrCode),
      name: safeCellText(po.customerName),
      mobile: safeCellText(po.customerMobile),
      channel: po.channel,
      provider: po.paymentProvider.toUpperCase(),
      ref: safeCellText(po.paymentReference),
      status: po.status === 'completed' ? 'Picked Up & Cleared' : 'Pre-Paid Pending Pickup',
      total: po.totalCentavos / 100,
      window: safeCellText(po.pickupWindow),
    });
    r.getCell('total').numFmt = '"₱"#,##0.00';
  }

  crm.addRow([]);
  const custHeader = crm.addRow([
    'Loyalty ID',
    'Customer Name',
    'Mobile (11-digit)',
    'Current Stamps (/8)',
    'Lifetime Rolls',
    'Free Rolls Redeemed',
    'Reward Status',
  ]);
  styleHeaderRow(custHeader);

  for (const c of snapshot.customers) {
    crm.addRow([
      safeCellText(c.id),
      safeCellText(c.name),
      safeCellText(c.mobile),
      c.stampCount,
      c.lifetimeRolls,
      c.freeRollsRedeemed,
      c.stampCount >= 8 ? 'Eligible for Free Roll' : `${8 - c.stampCount} more for free roll`,
    ]);
  }

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}
