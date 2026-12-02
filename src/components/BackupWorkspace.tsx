import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileJson,
  FileSpreadsheet,
  HardDriveDownload,
  Printer,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Table2,
  Upload,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { saveExportFile } from '../lib/apiClient.ts';
import {
  formatCentavos,
  getShelfLifeStatus,
  type EffectiveStockMap,
  type FullBackupBundle,
  type OutboxMutation,
  type StoreSnapshot,
} from '../shared/types.ts';

interface BackupWorkspaceProps {
  snapshot: StoreSnapshot;
  effectiveStock: EffectiveStockMap;
  outbox: OutboxMutation[];
  nowMs: number;
  isOffline: boolean;
  operatorName: string;
  onDownloadJsonBackup: () => Promise<boolean>;
  onImportJsonBackup: (bundle: FullBackupBundle) => Promise<boolean>;
  onDownloadExcelAnalytics: () => Promise<boolean>;
  onResetStoreData: () => Promise<boolean>;
}

export const BackupWorkspace: React.FC<BackupWorkspaceProps> = ({
  snapshot,
  effectiveStock,
  outbox,
  nowMs,
  isOffline,
  operatorName,
  onDownloadJsonBackup,
  onImportJsonBackup,
  onDownloadExcelAnalytics,
  onResetStoreData,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [downloadingJson, setDownloadingJson] = useState(false);
  const [downloadingExcel, setDownloadingExcel] = useState(false);
  const [importing, setImporting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [parsedBundle, setParsedBundle] = useState<FullBackupBundle | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [activeSheet, setActiveSheet] = useState<'inventory' | 'trial_balance' | 'ledger' | 'preorders'>('inventory');
  const [copiedSheet, setCopiedSheet] = useState(false);

  // 1. Live Chart Data — Walk-In vs. Online Stock by Crepe Roll Flavor
  const inventoryChartData = useMemo(() => {
    return snapshot.products
      .filter((p) => p.category === 'single_roll')
      .map((p) => ({
        name: p.name.replace(' & Cream', '').replace(' & ', '/'),
        fullName: p.name,
        walkIn: effectiveStock.walkIn[p.id] ?? 0,
        online: effectiveStock.online[p.id] ?? 0,
      }));
  }, [snapshot.products, effectiveStock]);

  // 2. Live Chart Data — Double-Entry Ledger Balances (Pesos)
  const financialChartData = useMemo(() => {
    const keyCodes = ['1010', '1020', '1200', '2050', '4010', '5010', '5020', '6020'];
    const colorByType: Record<string, string> = {
      asset: '#4B77BE',
      liability: '#D97706',
      revenue: '#15803D',
      expense: '#9E1B24',
      equity: '#765F59',
    };
    return snapshot.accounts
      .filter((a) => keyCodes.includes(a.code))
      .map((a) => ({
        code: a.code,
        shortName: `${a.code} ${a.name.split(' ')[0]}`,
        fullName: `${a.code} — ${a.name}`,
        pesos: Number((a.balanceCentavos / 100).toFixed(2)),
        centavos: a.balanceCentavos,
        fill: colorByType[a.type] ?? '#4B77BE',
      }));
  }, [snapshot.accounts]);

  // 3. Live Chart Data — Chilled Shelf-Life Health Distribution
  const shelfLifeChartData = useMemo(() => {
    const counts = { peak: 0, fresh: 0, soon: 0, expired: 0, spoiled: 0 };
    for (const b of snapshot.batches) {
      counts.spoiled += b.spoiledQuantity;
      const rem = b.walkInRemaining + b.onlineRemaining;
      if (rem <= 0) continue;
      const tier = getShelfLifeStatus(b.expiresAt, nowMs).tier;
      if (tier === 'peak_chilled') counts.peak += rem;
      else if (tier === 'fresh') counts.fresh += rem;
      else if (tier === 'expiring_soon') counts.soon += rem;
      else counts.expired += rem;
    }
    return [
      { label: 'Peak Chilled (14h+)', rolls: counts.peak, fill: '#15803D' },
      { label: 'Fresh Window (3–14h)', rolls: counts.fresh, fill: '#4B77BE' },
      { label: 'Expiring Soon (<3h)', rolls: counts.soon, fill: '#D97706' },
      { label: 'Expired (Locked)', rolls: counts.expired, fill: '#9E1B24' },
      { label: 'Spoiled Disposed', rolls: counts.spoiled, fill: '#8B5A50' },
    ];
  }, [snapshot.batches, nowMs]);

  const handleDownloadJson = async () => {
    setDownloadingJson(true);
    try {
      await onDownloadJsonBackup();
    } finally {
      setDownloadingJson(false);
    }
  };

  const handleDownloadExcel = async () => {
    setDownloadingExcel(true);
    try {
      await onDownloadExcelAnalytics();
    } finally {
      setDownloadingExcel(false);
    }
  };

  const handleDownloadCsvFallback = async () => {
    const safeCsv = (v: string | number) => {
      const s = String(v);
      const neutralized = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return `"${neutralized.replace(/"/g, '""')}"`;
    };
    const rows = [
      ['SKU', 'Crepe Roll Flavor', 'Retail (PHP)', 'Walk-In Stock', 'Online Stock', 'Total Stock'],
      ...snapshot.products
        .filter((p) => p.category === 'single_roll')
        .map((p) => {
          const w = effectiveStock.walkIn[p.id] ?? 0;
          const o = effectiveStock.online[p.id] ?? 0;
          return [
            p.sku,
            p.name,
            Math.round(p.retailPriceCentavos / 100),
            w,
            o,
            w + o,
          ];
        }),
    ];
    const csv = rows.map((r) => r.map(safeCsv).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const filename = `dreamrolls-stock-summary-${new Date().toISOString().slice(0, 10)}.csv`;
    await saveExportFile(filename, blob);
  };

  const parseBackupFile = async (file: File) => {
    setParseError(null);
    setParsedBundle(null);
    setSelectedFileName(file.name);

    if (!file.name.toLowerCase().endsWith('.json') && file.type !== 'application/json') {
      setParseError('Please select a valid Dream Rolls .json backup file.');
      return;
    }

    try {
      const text = await file.text();
      const raw = JSON.parse(text) as Partial<FullBackupBundle>;

      if (raw.schemaVersion !== 'dreamrolls-backup-v1' || !raw.tables) {
        setParseError(
          'This JSON file is not a valid Dream Rolls backup bundle (expected schemaVersion: "dreamrolls-backup-v1").'
        );
        return;
      }

      if (!Array.isArray(raw.tables.accounts) || !Array.isArray(raw.tables.products)) {
        setParseError('Backup file is incomplete: missing accounts or products catalog.');
        return;
      }

      setParsedBundle(raw as FullBackupBundle);
    } catch {
      setParseError('Could not read JSON file. Verify the file was not truncated or altered.');
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void parseBackupFile(file);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void parseBackupFile(file);
    }
  };

  const handleConfirmImport = async () => {
    if (!parsedBundle) return;
    setImporting(true);
    try {
      const ok = await onImportJsonBackup(parsedBundle);
      if (ok) {
        setParsedBundle(null);
        setSelectedFileName(null);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-semibold tracking-wide text-[#4B77BE]">
            Device Portability &amp; Business Intelligence
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#9E1B24]">
            backup &amp; excel analytics
          </h1>
          <p className="mt-0.5 text-sm text-[#765F59]">
            Transfer complete store data to a cashier&apos;s phone via JSON or export graphed analytics workbooks to Microsoft Excel.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-[#765F59]">
          <ShieldCheck className="h-4 w-4 text-[#15803D]" />
          <span>
            Active Ledger Variance:{' '}
            <strong className="font-mono text-[#15803D] tabular-nums">
              {formatCentavos(snapshot.trialBalance.varianceCentavos)}
            </strong>
          </span>
        </div>
      </div>

      {/* Section 1: Device Handoff (Features 1 & 2) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Card 1: Download Store Backup (.json) */}
        <div className="flex flex-col justify-between rounded-2xl border border-[#EBDCCB] bg-white p-5 sm:p-6">
          <div className="space-y-4">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F9F3E9] text-[#9E1B24]">
                <HardDriveDownload className="h-5 w-5" />
              </div>
              <div>
                <h2 className="font-display text-lg font-bold text-[#2A1815]">
                  1. Download Data for Another Device
                </h2>
                <p className="mt-0.5 text-xs leading-relaxed text-[#765F59]">
                  Switching from the store POS tablet to a cashier&apos;s personal phone? Download a verified JSON snapshot containing every menu item, chilled batch, pre-order, and double-entry ledger journal.
                </p>
              </div>
            </div>

            {/* Live Record Inventory Summary */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              <div className="rounded-xl border border-[#F3E9DB] bg-[#FFFDF7] p-3">
                <p className="text-[11px] text-[#765F59]">Menu Items</p>
                <p className="mt-0.5 font-mono text-lg font-bold text-[#2A1815] tabular-nums">
                  {snapshot.products.length}
                </p>
              </div>
              <div className="rounded-xl border border-[#F3E9DB] bg-[#FFFDF7] p-3">
                <p className="text-[11px] text-[#765F59]">Chilled Batches</p>
                <p className="mt-0.5 font-mono text-lg font-bold text-[#2A1815] tabular-nums">
                  {snapshot.batches.length}
                </p>
              </div>
              <div className="rounded-xl border border-[#F3E9DB] bg-[#FFFDF7] p-3">
                <p className="text-[11px] text-[#765F59]">Pre-Orders</p>
                <p className="mt-0.5 font-mono text-lg font-bold text-[#2A1815] tabular-nums">
                  {snapshot.preorders.length}
                </p>
              </div>
              <div className="rounded-xl border border-[#F3E9DB] bg-[#FFFDF7] p-3">
                <p className="text-[11px] text-[#765F59]">Ledger Journals</p>
                <p className="mt-0.5 font-mono text-lg font-bold text-[#9E1B24] tabular-nums">
                  {snapshot.journals.length}
                </p>
              </div>
              <div className="rounded-xl border border-[#F3E9DB] bg-[#FFFDF7] p-3">
                <p className="text-[11px] text-[#765F59]">Offline Outbox</p>
                <p className="mt-0.5 font-mono text-lg font-bold text-[#B45309] tabular-nums">
                  {outbox.length}
                </p>
              </div>
            </div>
          </div>

          <div className="mt-5 space-y-2.5 border-t border-[#F3E9DB] pt-4">
            <div className="flex items-center justify-between text-[11px] text-[#765F59]">
              <span>Signed by: {operatorName}</span>
              <span className="font-mono">schema: dreamrolls-backup-v1</span>
            </div>
            <button
              type="button"
              disabled={downloadingJson || isOffline}
              onClick={handleDownloadJson}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#9E1B24] px-4 py-3 text-xs font-semibold text-white hover:bg-[#82141C] disabled:opacity-45 transition-colors cursor-pointer"
            >
              <Download className="h-4 w-4" />
              {downloadingJson ? 'Preparing Backup JSON...' : 'Download Store Backup (.json)'}
            </button>
          </div>
        </div>

        {/* Card 2: Input / Import Data onto New Device (.json) */}
        <div className="flex flex-col justify-between rounded-2xl border border-[#EBDCCB] bg-white p-5 sm:p-6">
          <div className="space-y-4">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F9F3E9] text-[#4B77BE]">
                <Smartphone className="h-5 w-5" />
              </div>
              <div>
                <h2 className="font-display text-lg font-bold text-[#2A1815]">
                  2. Import Data to This Device
                </h2>
                <p className="mt-0.5 text-xs leading-relaxed text-[#765F59]">
                  On the cashier&apos;s phone or replacement terminal, select the downloaded <span className="font-mono text-[#2A1815]">.json</span> backup file. Every journal entry is audited for balanced double-entry totals before committing.
                </p>
              </div>
            </div>

            {/* File Input & Dropzone */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleFileChange}
              className="hidden"
            />
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
              }}
              className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors cursor-pointer ${
                dragActive
                  ? 'border-[#4B77BE] bg-[#4B77BE]/5'
                  : 'border-[#EBDCCB] bg-[#FFFDF7] hover:border-[#4B77BE]'
              }`}
            >
              <FileJson className="h-7 w-7 text-[#4B77BE]" />
              <p className="mt-2 text-xs font-semibold text-[#2A1815]">
                {selectedFileName ? selectedFileName : 'Choose a Dream Rolls .json backup file'}
              </p>
              <p className="mt-0.5 text-[11px] text-[#765F59]">
                Tap to browse phone / computer storage or drop file here
              </p>
            </div>

            {/* Validation Error */}
            {parseError && (
              <div className="flex items-start gap-2 rounded-xl border border-[#9E1B24]/30 bg-[#9E1B24]/5 p-3 text-xs text-[#9E1B24]">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{parseError}</span>
              </div>
            )}

            {/* Verified Pre-Import Preview */}
            {parsedBundle && (
              <div className="rounded-xl border border-[#15803D]/30 bg-[#15803D]/5 p-3.5 text-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#15803D]">
                    <CheckCircle2 className="h-4 w-4" />
                    Backup Verified — Ready to Load
                  </span>
                  <span className="font-mono text-[11px] text-[#765F59]">
                    {new Date(parsedBundle.exportedAt).toLocaleString()}
                  </span>
                </div>
                <p className="text-[11px] text-[#2A1815]">
                  <strong>{parsedBundle.storeName}</strong> · Exported by {parsedBundle.exportedBy}
                </p>
                <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-[#765F59] tabular-nums">
                  <span>{parsedBundle.tables.products.length} SKUs</span>
                  <span>{(parsedBundle.tables.production_batches ?? []).length} Batches</span>
                  <span>{(parsedBundle.tables.customers ?? []).length} Customers</span>
                  <span>{(parsedBundle.tables.journal_entries ?? []).length} Journals</span>
                  <span>{(parsedBundle.outbox ?? []).length} Queued Offline</span>
                </div>
                {parsedBundle.integrity && (
                  <p className="font-mono text-[11px] text-[#15803D] tabular-nums">
                    Trial Balance: DR {formatCentavos(parsedBundle.integrity.totalDebitsCentavos)} = CR{' '}
                    {formatCentavos(parsedBundle.integrity.totalCreditsCentavos)}
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-2.5 border-t border-[#F3E9DB] pt-4">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-[#EBDCCB] bg-white px-4 py-3 text-xs font-semibold text-[#2A1815] hover:bg-[#F9F3E9] whitespace-nowrap cursor-pointer"
            >
              <Upload className="h-4 w-4 text-[#4B77BE]" />
              Select JSON File
            </button>
            <button
              type="button"
              disabled={!parsedBundle || importing || isOffline}
              onClick={handleConfirmImport}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#4B77BE] px-4 py-3 text-xs font-semibold text-white hover:bg-[#3A62A3] disabled:opacity-45 whitespace-nowrap transition-colors cursor-pointer"
            >
              <RefreshCw className={`h-4 w-4 ${importing ? 'animate-spin' : ''}`} />
              {importing ? 'Restoring Data...' : 'Import & Restore Device'}
            </button>
          </div>
        </div>
      </div>

      {/* Section 2: Graphed Store Analytics & Excel Workbook Export (Feature 5) */}
      <div className="rounded-2xl border border-[#EBDCCB] bg-white p-5 sm:p-6 space-y-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between border-b border-[#F3E9DB] pb-5">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F9F3E9] text-[#15803D]">
              <BarChart3 className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-display text-xl font-bold text-[#9E1B24]">
                Graphed Store Analytics &amp; Excel Export
              </h2>
              <p className="mt-0.5 text-xs text-[#765F59]">
                Live visual charts below are embedded directly as high-DPI graphs inside Sheet 1 of the downloadable Microsoft Excel (.xlsx) workbook alongside 4 live formula tabs.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#EBDCCB] bg-white px-3 py-2 text-xs font-semibold text-[#2A1815] hover:bg-[#F9F3E9] whitespace-nowrap cursor-pointer"
            >
              <Printer className="h-3.5 w-3.5 text-[#4B77BE]" />
              Print / PDF
            </button>
            <button
              type="button"
              onClick={handleDownloadCsvFallback}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#EBDCCB] bg-white px-3 py-2 text-xs font-semibold text-[#765F59] hover:bg-[#F9F3E9] hover:text-[#2A1815] whitespace-nowrap cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </button>
            <button
              type="button"
              disabled={downloadingExcel || isOffline}
              onClick={handleDownloadExcel}
              className="inline-flex items-center gap-2 rounded-xl bg-[#15803D] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#116831] disabled:opacity-45 whitespace-nowrap transition-colors cursor-pointer"
            >
              <FileSpreadsheet className="h-4 w-4" />
              {downloadingExcel ? 'Building Excel...' : 'Download .xlsx'}
            </button>
          </div>
        </div>

        {/* Live In-App Spreadsheet Viewer + 1-Click Copy for Google Sheets */}
        <div className="rounded-xl border border-[#EBDCCB] bg-[#FFFDF7] overflow-hidden">
          <div className="flex flex-col gap-3 border-b border-[#EBDCCB] bg-[#F9F3E9] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <Table2 className="h-4 w-4 text-[#9E1B24]" />
              <h3 className="font-display text-sm sm:text-base font-bold text-[#2A1815]">
                Live Spreadsheet Viewer
              </h3>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex flex-wrap items-center rounded-lg border border-[#EBDCCB] bg-white p-0.5">
                {(
                  [
                    ['inventory', 'Inventory & Menu'],
                    ['trial_balance', 'Trial Balance'],
                    ['ledger', 'Journal Ledger'],
                    ['preorders', 'Pre-Orders'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setActiveSheet(key);
                      setCopiedSheet(false);
                    }}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                      activeSheet === key
                        ? 'bg-[#9E1B24] text-white'
                        : 'text-[#765F59] hover:text-[#2A1815]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={async () => {
                  const peso = (c: number) => String(Math.round(c / 100));
                  let tsvRows: string[][] = [];
                  if (activeSheet === 'inventory') {
                    tsvRows = [
                      ['SKU', 'Item Name', 'Category', 'Retail (PHP)', 'Unit Cost (PHP)', 'Walk-In Left', 'Online Left', 'Total Left'],
                      ...snapshot.products.map((p) => {
                        const w = effectiveStock.walkIn[p.id] ?? 0;
                        const o = effectiveStock.online[p.id] ?? 0;
                        return [p.sku, p.name, p.category, peso(p.retailPriceCentavos), peso(p.unitCostCentavos), String(w), String(o), String(w + o)];
                      }),
                    ];
                  } else if (activeSheet === 'trial_balance') {
                    tsvRows = [
                      ['Code', 'Account Name', 'Type', 'Debits (PHP)', 'Credits (PHP)', 'Net Balance (PHP)'],
                      ...snapshot.accounts.map((a) => [
                        a.code,
                        a.name,
                        a.type,
                        peso(a.debitTotalCentavos),
                        peso(a.creditTotalCentavos),
                        peso(a.balanceCentavos),
                      ]),
                    ];
                  } else if (activeSheet === 'ledger') {
                    tsvRows = [
                      ['Entry #', 'Timestamp', 'Reference', 'Account', 'Debit (PHP)', 'Credit (PHP)', 'Memo'],
                      ...snapshot.journals.flatMap((je) =>
                        je.lines.map((l) => [
                          je.entryNumber,
                          je.createdAt.slice(0, 16).replace('T', ' '),
                          je.referenceCode,
                          `${l.accountCode} ${l.accountName}`,
                          peso(l.debitCentavos),
                          peso(l.creditCentavos),
                          l.memo,
                        ])
                      ),
                    ];
                  } else {
                    tsvRows = [
                      ['QR Code', 'Customer', 'Mobile', 'Channel', 'Provider', 'Payment Ref', 'Total (PHP)', 'Status', 'Pickup Window'],
                      ...snapshot.preorders.map((po) => [
                        po.qrCode,
                        po.customerName,
                        po.customerMobile,
                        po.channel,
                        po.paymentProvider.toUpperCase(),
                        po.paymentReference,
                        peso(po.totalCentavos),
                        po.status,
                        po.pickupWindow,
                      ]),
                    ];
                  }
                  const tsv = tsvRows.map((r) => r.join('\t')).join('\n');
                  try {
                    await navigator.clipboard.writeText(tsv);
                    setCopiedSheet(true);
                    window.setTimeout(() => setCopiedSheet(false), 3000);
                  } catch {
                    const ta = document.createElement('textarea');
                    ta.value = tsv;
                    document.body.appendChild(ta);
                    ta.select();
                    document.execCommand('copy');
                    document.body.removeChild(ta);
                    setCopiedSheet(true);
                    window.setTimeout(() => setCopiedSheet(false), 3000);
                  }
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  copiedSheet
                    ? 'bg-[#15803D] text-white'
                    : 'bg-[#4B77BE] text-white hover:bg-[#3A62A3]'
                }`}
              >
                {copiedSheet ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedSheet ? 'Copied! Paste into Google Sheets' : 'Copy for Google Sheets'}
              </button>
            </div>
          </div>

          <div className="max-h-72 overflow-auto bg-white">
            {activeSheet === 'inventory' && (
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[#FFFDF7] border-b border-[#EBDCCB] text-[#765F59]">
                  <tr>
                    <th className="px-3 py-2 font-semibold">SKU</th>
                    <th className="px-3 py-2 font-semibold">Item Name</th>
                    <th className="px-3 py-2 text-right font-semibold">Price</th>
                    <th className="px-3 py-2 text-right font-semibold">Cost</th>
                    <th className="px-3 py-2 text-right font-semibold">Walk-In</th>
                    <th className="px-3 py-2 text-right font-semibold">Online</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DB] font-mono tabular-nums">
                  {snapshot.products.map((p) => (
                    <tr key={p.id} className="hover:bg-[#FFFDF7]">
                      <td className="px-3 py-2 text-[#765F59]">{p.sku}</td>
                      <td className="px-3 py-2 font-sans font-semibold text-[#2A1815]">{p.name}</td>
                      <td className="px-3 py-2 text-right font-semibold text-[#9E1B24]">
                        {formatCentavos(p.retailPriceCentavos)}
                      </td>
                      <td className="px-3 py-2 text-right text-[#765F59]">
                        {formatCentavos(p.unitCostCentavos)}
                      </td>
                      <td className="px-3 py-2 text-right font-semibold text-[#15803D]">
                        {effectiveStock.walkIn[p.id] ?? 0}
                      </td>
                      <td className="px-3 py-2 text-right text-[#4B77BE]">
                        {effectiveStock.online[p.id] ?? 0}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {activeSheet === 'trial_balance' && (
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[#FFFDF7] border-b border-[#EBDCCB] text-[#765F59]">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Code</th>
                    <th className="px-3 py-2 font-semibold">Account</th>
                    <th className="px-3 py-2 font-semibold">Type</th>
                    <th className="px-3 py-2 text-right font-semibold">Debits</th>
                    <th className="px-3 py-2 text-right font-semibold">Credits</th>
                    <th className="px-3 py-2 text-right font-semibold">Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DB] font-mono tabular-nums">
                  {snapshot.accounts.map((a) => (
                    <tr key={a.code} className="hover:bg-[#FFFDF7]">
                      <td className="px-3 py-2 font-semibold text-[#4B77BE]">{a.code}</td>
                      <td className="px-3 py-2 font-sans font-semibold text-[#2A1815]">{a.name}</td>
                      <td className="px-3 py-2 font-sans capitalize text-[#765F59]">{a.type}</td>
                      <td className="px-3 py-2 text-right">{formatCentavos(a.debitTotalCentavos)}</td>
                      <td className="px-3 py-2 text-right">{formatCentavos(a.creditTotalCentavos)}</td>
                      <td className="px-3 py-2 text-right font-bold text-[#2A1815]">
                        {formatCentavos(a.balanceCentavos)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {activeSheet === 'ledger' && (
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[#FFFDF7] border-b border-[#EBDCCB] text-[#765F59]">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Entry #</th>
                    <th className="px-3 py-2 font-semibold">Ref</th>
                    <th className="px-3 py-2 font-semibold">Account</th>
                    <th className="px-3 py-2 text-right font-semibold">Debit</th>
                    <th className="px-3 py-2 text-right font-semibold">Credit</th>
                    <th className="px-3 py-2 font-semibold">Memo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DB] font-mono tabular-nums">
                  {snapshot.journals.slice(0, 30).flatMap((je) =>
                    je.lines.map((l) => (
                      <tr key={l.id} className="hover:bg-[#FFFDF7]">
                        <td className="px-3 py-2 text-[#4B77BE] whitespace-nowrap">{je.entryNumber}</td>
                        <td className="px-3 py-2 text-[#765F59] whitespace-nowrap">{je.referenceCode}</td>
                        <td className="px-3 py-2 font-sans text-[#2A1815]">
                          {l.accountCode} · {l.accountName}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {l.debitCentavos > 0 ? formatCentavos(l.debitCentavos) : '—'}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {l.creditCentavos > 0 ? formatCentavos(l.creditCentavos) : '—'}
                        </td>
                        <td className="px-3 py-2 font-sans text-[#765F59]">{l.memo}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}

            {activeSheet === 'preorders' && (
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[#FFFDF7] border-b border-[#EBDCCB] text-[#765F59]">
                  <tr>
                    <th className="px-3 py-2 font-semibold">QR</th>
                    <th className="px-3 py-2 font-semibold">Customer</th>
                    <th className="px-3 py-2 font-semibold">Ref</th>
                    <th className="px-3 py-2 text-right font-semibold">Total</th>
                    <th className="px-3 py-2 font-semibold">Status</th>
                    <th className="px-3 py-2 font-semibold">Window</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DB] font-mono tabular-nums">
                  {snapshot.preorders.map((po) => (
                    <tr key={po.id} className="hover:bg-[#FFFDF7]">
                      <td className="px-3 py-2 font-semibold text-[#4B77BE] whitespace-nowrap">{po.qrCode}</td>
                      <td className="px-3 py-2 font-sans font-semibold text-[#2A1815]">{po.customerName}</td>
                      <td className="px-3 py-2 text-[#765F59]">{po.paymentReference}</td>
                      <td className="px-3 py-2 text-right font-semibold text-[#9E1B24]">
                        {formatCentavos(po.totalCentavos)}
                      </td>
                      <td className="px-3 py-2 font-sans">
                        <span
                          className={`rounded-md px-2 py-0.5 text-[10px] font-semibold ${
                            po.status === 'completed'
                              ? 'bg-[#15803D]/10 text-[#15803D]'
                              : 'bg-[#B45309]/10 text-[#B45309]'
                          }`}
                        >
                          {po.status === 'completed' ? 'Picked Up' : 'Pending Pickup'}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-sans text-[#765F59]">{po.pickupWindow}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        {/* Chart 1: Walk-In vs Online Stock by Flavor */}
        <div className="rounded-xl border border-[#F3E9DB] bg-[#FFFDF7] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-bold text-[#2A1815]">
                Walk-In Counter vs. Online Pre-Order Stock
              </h3>
              <p className="text-[11px] text-[#765F59]">
                Live unexpired crepe roll inventory pools across all flavors (embedded in Excel Sheet 1)
              </p>
            </div>
          </div>
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={inventoryChartData}
                margin={{ top: 8, right: 16, left: -12, bottom: 28 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#EBDCCB" vertical={false} />
                <XAxis
                  dataKey="name"
                  tick={{ fontSize: 10, fill: '#765F59' }}
                  interval={0}
                  angle={-22}
                  textAnchor="end"
                  height={48}
                />
                <YAxis tick={{ fontSize: 11, fill: '#765F59' }} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#FFFDF7',
                    borderColor: '#EBDCCB',
                    borderRadius: 12,
                    fontSize: 12,
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 11, paddingTop: 6 }} />
                <Bar dataKey="walkIn" name="Walk-In Counter" fill="#9E1B24" radius={[4, 4, 0, 0]} />
                <Bar dataKey="online" name="Online Pre-Order" fill="#4B77BE" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Charts 2 & 3 Side-by-Side */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Chart 2: Double-Entry Ledger Balances (PHP) */}
          <div className="rounded-xl border border-[#F3E9DB] bg-[#FFFDF7] p-4">
            <h3 className="font-display text-base font-bold text-[#2A1815]">
              Double-Entry Ledger Balances (₱)
            </h3>
            <p className="mb-3 text-[11px] text-[#765F59]">
              Cash, GCash/Maya Clearing, Inventory, Unearned Revenue, Sales &amp; Expenses
            </p>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={financialChartData}
                  margin={{ top: 8, right: 12, left: 6, bottom: 24 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#EBDCCB" vertical={false} />
                  <XAxis
                    dataKey="code"
                    tick={{ fontSize: 11, fill: '#765F59' }}
                    interval={0}
                  />
                  <YAxis
                    tick={{ fontSize: 10, fill: '#765F59' }}
                    tickFormatter={(v: number) => `₱${v.toLocaleString()}`}
                  />
                  <Tooltip
                    formatter={(value) => [
                      `₱${Math.round(Number(value ?? 0)).toLocaleString('en-PH')}`,
                      'Balance',
                    ]}
                    labelFormatter={(code) =>
                      financialChartData.find((d) => d.code === code)?.fullName ?? String(code)
                    }
                    contentStyle={{
                      backgroundColor: '#FFFDF7',
                      borderColor: '#EBDCCB',
                      borderRadius: 12,
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="pesos" name="Account Balance" radius={[4, 4, 0, 0]}>
                    {financialChartData.map((entry) => (
                      <Cell key={entry.code} fill={entry.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Chart 3: Chilled Stock Shelf-Life Health */}
          <div className="rounded-xl border border-[#F3E9DB] bg-[#FFFDF7] p-4">
            <h3 className="font-display text-base font-bold text-[#2A1815]">
              Chilled Stock Shelf-Life Health
            </h3>
            <p className="mb-3 text-[11px] text-[#765F59]">
              FEFO freshness tiers across active chilled trays plus logged spoilage
            </p>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={shelfLifeChartData}
                  layout="vertical"
                  margin={{ top: 8, right: 20, left: 10, bottom: 8 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#EBDCCB" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#765F59' }} allowDecimals={false} />
                  <YAxis
                    type="category"
                    dataKey="label"
                    width={132}
                    tick={{ fontSize: 10, fill: '#2A1815' }}
                  />
                  <Tooltip
                    formatter={(value) => [`${Number(value ?? 0)} rolls`, 'Quantity']}
                    contentStyle={{
                      backgroundColor: '#FFFDF7',
                      borderColor: '#EBDCCB',
                      borderRadius: 12,
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="rolls" name="Crepe Rolls" radius={[0, 4, 4, 0]}>
                    {shelfLifeChartData.map((entry) => (
                      <Cell key={entry.label} fill={entry.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      </div>

      {/* Section 3: Start Fresh Store (Clear Demo / Sample Transactions) */}
      <div className="flex flex-col gap-3 rounded-2xl border border-[#EBDCCB] bg-white p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="font-display text-base font-bold text-[#2A1815]">
            Start Fresh Store (Clear Demo Data)
          </h3>
          <p className="mt-0.5 text-xs text-[#765F59]">
            Clears all sample batches, pre-orders, and ledger journals so you can start a real store day from zero. Your Menu items &amp; Chart of Accounts stay intact.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {confirmReset ? (
            <>
              <button
                type="button"
                disabled={resetting}
                onClick={async () => {
                  setResetting(true);
                  try {
                    const ok = await onResetStoreData();
                    if (ok) setConfirmReset(false);
                  } finally {
                    setResetting(false);
                  }
                }}
                className="rounded-xl bg-[#B91C1C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#991B1B] disabled:opacity-50 cursor-pointer"
              >
                {resetting ? 'Resetting...' : 'Confirm Clear Data'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="rounded-xl border border-[#EBDCCB] bg-white px-3 py-2 text-xs font-semibold text-[#765F59] cursor-pointer"
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={isOffline}
              onClick={() => setConfirmReset(true)}
              className="rounded-xl border border-[#9E1B24]/40 bg-[#FAF5F2] px-4 py-2 text-xs font-semibold text-[#9E1B24] hover:bg-[#9E1B24] hover:text-white disabled:opacity-45 transition-colors cursor-pointer"
            >
              Clear Demo Data
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
