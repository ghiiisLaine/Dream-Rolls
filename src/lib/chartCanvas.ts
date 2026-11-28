import {
  computeEffectiveStock,
  getShelfLifeStatus,
  type StoreSnapshot,
} from '../shared/types.ts';

function createHiDpiCanvas(width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  return { canvas, ctx };
}

function drawCardFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  title: string,
  subtitle: string
) {
  ctx.fillStyle = '#FFFDF7';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = '#EBDCCB';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, w - 2, h - 2);

  ctx.fillStyle = '#9E1B24';
  ctx.font = 'bold 16px Georgia, serif';
  ctx.fillText(title, 22, 30);

  ctx.fillStyle = '#765F59';
  ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText(subtitle, 22, 48);
}

/**
 * Renders 3 crisp, Dream Rolls-styled charts onto HTML5 Canvas and returns base64 PNGs
 * so they can be embedded directly into the Excel (.xlsx) Executive Charts sheet.
 */
export function renderAnalyticsChartsToPng(
  snapshot: StoreSnapshot,
  nowMs: number = Date.now()
): {
  inventoryPng: string;
  financialPng: string;
  shelfLifePng: string;
} {
  const effective = computeEffectiveStock(snapshot.products, snapshot.batches, nowMs);
  const singleRolls = snapshot.products.filter((p) => p.category === 'single_roll');

  // -------------------------------------------------------------------------
  // 1. Walk-In vs Online Pool Stock by Crepe Roll Flavor (Grouped Bar Chart)
  // -------------------------------------------------------------------------
  const invW = 760;
  const invH = 380;
  const { canvas: invCanvas, ctx: invCtx } = createHiDpiCanvas(invW, invH);
  drawCardFrame(
    invCtx,
    invW,
    invH,
    'Walk-In Counter vs. Online Pre-Order Stock by Flavor',
    'Unexpired sellable rolls partitioned across independent inventory pools'
  );

  // Legend
  invCtx.fillStyle = '#9E1B24';
  invCtx.fillRect(invW - 245, 22, 12, 12);
  invCtx.fillStyle = '#2A1815';
  invCtx.font = 'bold 11px sans-serif';
  invCtx.fillText('Walk-In Pool', invW - 228, 32);

  invCtx.fillStyle = '#4B77BE';
  invCtx.fillRect(invW - 130, 22, 12, 12);
  invCtx.fillStyle = '#2A1815';
  invCtx.fillText('Online Pool', invW - 113, 32);

  const chartLeft = 48;
  const chartRight = invW - 24;
  const chartTop = 74;
  const chartBottom = invH - 86;
  const chartW = chartRight - chartLeft;
  const chartH = chartBottom - chartTop;

  const maxStock = Math.max(
    6,
    ...singleRolls.map((p) => Math.max(effective.walkIn[p.id] ?? 0, effective.online[p.id] ?? 0))
  );
  const yStep = Math.ceil(maxStock / 4);
  const yMax = yStep * 4;

  // Horizontal gridlines & Y ticks
  invCtx.strokeStyle = '#F0E4D4';
  invCtx.lineWidth = 1;
  invCtx.font = '10px monospace';
  invCtx.fillStyle = '#765F59';
  invCtx.textAlign = 'right';
  for (let i = 0; i <= 4; i++) {
    const val = i * yStep;
    const y = chartBottom - (val / yMax) * chartH;
    invCtx.beginPath();
    invCtx.moveTo(chartLeft, y);
    invCtx.lineTo(chartRight, y);
    invCtx.stroke();
    invCtx.fillText(String(val), chartLeft - 8, y + 3);
  }

  const groupW = chartW / Math.max(1, singleRolls.length);
  const barW = Math.min(18, Math.max(8, (groupW - 12) / 2));

  singleRolls.forEach((p, idx) => {
    const gx = chartLeft + idx * groupW + groupW / 2;
    const walkVal = effective.walkIn[p.id] ?? 0;
    const onlineVal = effective.online[p.id] ?? 0;

    const walkH = (walkVal / yMax) * chartH;
    const onlineH = (onlineVal / yMax) * chartH;

    // Walk-In bar
    invCtx.fillStyle = '#9E1B24';
    invCtx.fillRect(gx - barW - 1, chartBottom - walkH, barW, walkH);
    if (walkVal > 0) {
      invCtx.fillStyle = '#9E1B24';
      invCtx.font = 'bold 9px monospace';
      invCtx.textAlign = 'center';
      invCtx.fillText(String(walkVal), gx - barW / 2 - 1, chartBottom - walkH - 4);
    }

    // Online bar
    invCtx.fillStyle = '#4B77BE';
    invCtx.fillRect(gx + 1, chartBottom - onlineH, barW, onlineH);
    if (onlineVal > 0) {
      invCtx.fillStyle = '#4B77BE';
      invCtx.font = 'bold 9px monospace';
      invCtx.textAlign = 'center';
      invCtx.fillText(String(onlineVal), gx + barW / 2 + 1, chartBottom - onlineH - 4);
    }

    // Rotated short label
    invCtx.save();
    invCtx.translate(gx, chartBottom + 10);
    invCtx.rotate(-Math.PI / 5);
    invCtx.fillStyle = '#2A1815';
    invCtx.font = '10px sans-serif';
    invCtx.textAlign = 'right';
    const shortName = p.name.length > 15 ? `${p.name.slice(0, 14)}…` : p.name;
    invCtx.fillText(shortName, 0, 0);
    invCtx.restore();
  });

  // -------------------------------------------------------------------------
  // 2. General Ledger Financial Balances (PHP)
  // -------------------------------------------------------------------------
  const finW = 760;
  const finH = 350;
  const { canvas: finCanvas, ctx: finCtx } = createHiDpiCanvas(finW, finH);
  drawCardFrame(
    finCtx,
    finW,
    finH,
    'Double-Entry Ledger Balances (Philippine Peso)',
    'Real-time account balances from immutable integer-centavo journal entries'
  );

  const acctMap = new Map(snapshot.accounts.map((a) => [a.code, a]));
  const finBars = [
    { label: '1010 Cash', pesos: Math.max(0, (acctMap.get('1010')?.balanceCentavos ?? 0) / 100), color: '#15803D' },
    { label: '1020 GCash/Maya', pesos: Math.max(0, (acctMap.get('1020')?.balanceCentavos ?? 0) / 100), color: '#4B77BE' },
    { label: '1200 Inventory', pesos: Math.max(0, (acctMap.get('1200')?.balanceCentavos ?? 0) / 100), color: '#B45309' },
    { label: '2050 Unearned', pesos: Math.max(0, (acctMap.get('2050')?.balanceCentavos ?? 0) / 100), color: '#F48296' },
    { label: '4010 Sales Rev', pesos: Math.max(0, (acctMap.get('4010')?.balanceCentavos ?? 0) / 100), color: '#9E1B24' },
    { label: '5010 COGS', pesos: Math.max(0, (acctMap.get('5010')?.balanceCentavos ?? 0) / 100), color: '#765F59' },
    { label: '5020 Spoilage', pesos: Math.max(0, (acctMap.get('5020')?.balanceCentavos ?? 0) / 100), color: '#DC2626' },
    { label: '6020 Loyalty Promo', pesos: Math.max(0, (acctMap.get('6020')?.balanceCentavos ?? 0) / 100), color: '#D97706' },
  ];

  const fLeft = 72;
  const fRight = finW - 24;
  const fTop = 74;
  const fBottom = finH - 56;
  const fW = fRight - fLeft;
  const fH = fBottom - fTop;

  const maxPeso = Math.max(1000, ...finBars.map((b) => b.pesos));
  const fMax = Math.ceil(maxPeso / 1000) * 1000;

  finCtx.strokeStyle = '#F0E4D4';
  finCtx.lineWidth = 1;
  finCtx.font = '10px monospace';
  finCtx.fillStyle = '#765F59';
  finCtx.textAlign = 'right';
  for (let i = 0; i <= 4; i++) {
    const val = (fMax / 4) * i;
    const y = fBottom - (val / fMax) * fH;
    finCtx.beginPath();
    finCtx.moveTo(fLeft, y);
    finCtx.lineTo(fRight, y);
    finCtx.stroke();
    finCtx.fillText(`₱${Math.round(val).toLocaleString()}`, fLeft - 8, y + 3);
  }

  const slotW = fW / finBars.length;
  const bWidth = Math.min(44, slotW * 0.56);

  finBars.forEach((item, idx) => {
    const cx = fLeft + idx * slotW + slotW / 2;
    const bh = (item.pesos / fMax) * fH;
    finCtx.fillStyle = item.color;
    finCtx.fillRect(cx - bWidth / 2, fBottom - bh, bWidth, bh);

    finCtx.fillStyle = '#2A1815';
    finCtx.font = 'bold 9.5px monospace';
    finCtx.textAlign = 'center';
    finCtx.fillText(`₱${Math.round(item.pesos).toLocaleString()}`, cx, fBottom - bh - 6);

    finCtx.fillStyle = '#2A1815';
    finCtx.font = '10px sans-serif';
    finCtx.fillText(item.label, cx, fBottom + 18);
  });

  // -------------------------------------------------------------------------
  // 3. Chilled Stock Shelf-Life Health Distribution (Horizontal Bar Chart)
  // -------------------------------------------------------------------------
  const shW = 760;
  const shH = 310;
  const { canvas: shCanvas, ctx: shCtx } = createHiDpiCanvas(shW, shH);
  drawCardFrame(
    shCtx,
    shW,
    shH,
    'Chilled Stock Shelf-Life Health (FEFO Distribution)',
    'Active units grouped by cold-chain freshness tier plus formally disposed spoilage'
  );

  let peak = 0;
  let fresh = 0;
  let expiringSoon = 0;
  let expired = 0;
  let spoiled = 0;

  for (const b of snapshot.batches) {
    spoiled += b.spoiledQuantity;
    const rem = b.walkInRemaining + b.onlineRemaining;
    if (rem <= 0) continue;
    const st = getShelfLifeStatus(b.expiresAt, nowMs);
    if (st.tier === 'peak_chilled') peak += rem;
    else if (st.tier === 'fresh') fresh += rem;
    else if (st.tier === 'expiring_soon') expiringSoon += rem;
    else expired += rem;
  }

  const shBars = [
    { label: 'Peak Chilled (14h+ left)', count: peak, color: '#15803D' },
    { label: 'Fresh Window (3h–14h)', count: fresh, color: '#4B77BE' },
    { label: 'Expiring Soon (< 3h)', count: expiringSoon, color: '#D97706' },
    { label: 'Expired — Awaiting Disposal', count: expired, color: '#B91C1C' },
    { label: 'Spoiled & Written Off (5020)', count: spoiled, color: '#765F59' },
  ];

  const maxTier = Math.max(10, ...shBars.map((b) => b.count));
  const hLeft = 200;
  const hRight = shW - 64;
  const hW = hRight - hLeft;

  shBars.forEach((row, idx) => {
    const y = 84 + idx * 42;
    shCtx.fillStyle = '#2A1815';
    shCtx.font = 'bold 11px sans-serif';
    shCtx.textAlign = 'right';
    shCtx.fillText(row.label, hLeft - 14, y + 16);

    shCtx.fillStyle = '#F3E9DB';
    shCtx.fillRect(hLeft, y, hW, 24);

    const w = Math.max(row.count > 0 ? 6 : 0, (row.count / maxTier) * hW);
    shCtx.fillStyle = row.color;
    shCtx.fillRect(hLeft, y, w, 24);

    shCtx.fillStyle = '#2A1815';
    shCtx.font = 'bold 11px monospace';
    shCtx.textAlign = 'left';
    shCtx.fillText(`${row.count} rolls`, hLeft + w + 10, y + 16);
  });

  return {
    inventoryPng: invCanvas.toDataURL('image/png'),
    financialPng: finCanvas.toDataURL('image/png'),
    shelfLifePng: shCanvas.toDataURL('image/png'),
  };
}
