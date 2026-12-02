import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Zap,
} from 'lucide-react';
import { isTauriRuntime } from '../lib/apiClient.ts';
import { POSTGRESQL_DDL_REFERENCE } from '../shared/postgresReference.ts';
import {
  formatCentavos,
  type Account,
  type JournalEntry,
  type OutboxMutation,
  type Product,
  type TrialBalance,
} from '../shared/types.ts';

interface LedgerSyncWorkspaceProps {
  accounts: Account[];
  journals: JournalEntry[];
  trialBalance: TrialBalance;
  products: Product[];
  outbox: OutboxMutation[];
  isOffline: boolean;
  isSyncing: boolean;
  onSyncNow: () => Promise<void>;
  onSimulateDepletion: (productId: string) => Promise<boolean>;
  onResolveByReallocating: (mutation: OutboxMutation) => Promise<void>;
  onRetryMutation: (mutation: OutboxMutation) => Promise<void>;
  onDiscardMutation: (mutationId: string) => Promise<void>;
}

const EVENT_LABELS: Record<JournalEntry['eventType'], string> = {
  pos_walkin_sale: 'Walk-In POS Sale',
  pos_loyalty_redemption: 'Loyalty Redemption',
  preorder_payment: 'Pre-Order Payment (Liability)',
  preorder_pickup_clearing: 'Pickup Clearing (Realized)',
  batch_production_capitalization: 'Batch Production',
  spoilage_writeoff: 'Shelf-Life Spoilage',
};

export const LedgerSyncWorkspace: React.FC<LedgerSyncWorkspaceProps> = ({
  accounts,
  journals,
  trialBalance,
  products,
  outbox,
  isOffline,
  isSyncing,
  onSyncNow,
  onSimulateDepletion,
  onResolveByReallocating,
  onRetryMutation,
  onDiscardMutation,
}) => {
  const [subTab, setSubTab] = useState<'ledger' | 'sync' | 'postgres'>(
    outbox.some((m) => m.status === 'conflict') ? 'sync' : 'ledger'
  );
  const [eventFilter, setEventFilter] = useState<'all' | JournalEntry['eventType']>('all');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [simProductId, setSimProductId] = useState('prod-ube-keso');
  const [simRunning, setSimRunning] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);

  const singleRolls = useMemo(
    () => products.filter((p) => p.category === 'single_roll'),
    [products]
  );

  const filteredJournals = useMemo(() => {
    if (eventFilter === 'all') return journals;
    return journals.filter((j) => j.eventType === eventFilter);
  }, [journals, eventFilter]);

  const conflictCount = outbox.filter((m) => m.status === 'conflict').length;
  const pendingCount = outbox.filter((m) => m.status === 'pending').length;

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(POSTGRESQL_DDL_REFERENCE);
      setCopiedSql(true);
      window.setTimeout(() => setCopiedSql(false), 2000);
    } catch {
      // Clipboard blocked in sandboxed iframe
    }
  };

  const handleSimulateConflict = async () => {
    setSimRunning(true);
    try {
      await onSimulateDepletion(simProductId);
    } finally {
      setSimRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-semibold tracking-wide text-[#4B77BE]">
            Financial Integrity · Immutable Double-Entry Accounting &amp; Offline Sync
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#9E1B24]">
            automated ledger &amp; sync
          </h1>
          <p className="mt-0.5 text-sm text-[#765F59]">
            Zero-void append-only journal entries with automatic offline conflict resolution.
          </p>
        </div>

        <div className="inline-flex items-center rounded-lg border border-[#EBDCCB] bg-[#F9F3E9] p-1">
          <button
            type="button"
            onClick={() => setSubTab('ledger')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'ledger' ? 'bg-white text-[#9E1B24] shadow-xs' : 'text-[#765F59] hover:text-[#2A1815]'
            }`}
          >
            Double-Entry Ledger
          </button>
          <button
            type="button"
            onClick={() => setSubTab('sync')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'sync' ? 'bg-white text-[#9E1B24] shadow-xs' : 'text-[#765F59] hover:text-[#2A1815]'
            }`}
          >
            Offline Outbox &amp; Conflicts {outbox.length > 0 ? `(${outbox.length})` : ''}
          </button>
          {!isTauriRuntime() && (
            <button
              type="button"
              onClick={() => setSubTab('postgres')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'postgres' ? 'bg-white text-[#9E1B24] shadow-xs' : 'text-[#765F59] hover:text-[#2A1815]'
              }`}
            >
              PostgreSQL DDL
            </button>
          )}
        </div>
      </div>

      {/* Today's Shift Sales Summary (Z-Reading) */}
      {(() => {
        const todayPrefix = new Date().toISOString().slice(0, 10);
        const todayJournals = journals.filter((je) => je.createdAt.startsWith(todayPrefix));
        let cashToday = 0;
        let ewalletToday = 0;
        let salesToday = 0;
        let ordersToday = 0;
        for (const je of todayJournals) {
          if (je.eventType === 'pos_walkin_sale' || je.eventType === 'preorder_pickup_clearing') {
            ordersToday += 1;
          }
          for (const l of je.lines) {
            if (l.accountCode === '1010') cashToday += l.debitCentavos;
            if (l.accountCode === '1020') ewalletToday += l.debitCentavos;
            if (l.accountCode === '4010') salesToday += l.creditCentavos;
          }
        }
        return (
          <div className="rounded-2xl border border-[#EBDCCB] bg-[#FFFDF7] p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#F3E9DB]">
              <div>
                <h2 className="font-display text-base font-bold text-[#9E1B24]">
                  Today&apos;s Shift Sales Summary (Z-Reading)
                </h2>
                <p className="text-[11px] text-[#765F59]">
                  Live cash drawer &amp; e-wallet totals for {todayPrefix}
                </p>
              </div>
              <span className="rounded-md bg-[#F9F3E9] px-2.5 py-1 font-mono text-xs font-semibold text-[#2A1815] tabular-nums">
                {ordersToday} completed {ordersToday === 1 ? 'order' : 'orders'}
              </span>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-3">
              <div className="rounded-xl border border-[#F3E9DB] bg-white p-3">
                <p className="text-[11px] font-medium text-[#765F59]">Realized Sales</p>
                <p className="mt-0.5 font-mono text-lg sm:text-xl font-bold text-[#9E1B24] tabular-nums">
                  {formatCentavos(salesToday)}
                </p>
              </div>
              <div className="rounded-xl border border-[#F3E9DB] bg-white p-3">
                <p className="text-[11px] font-medium text-[#765F59]">Cash Drawer</p>
                <p className="mt-0.5 font-mono text-lg sm:text-xl font-bold text-[#15803D] tabular-nums">
                  {formatCentavos(cashToday)}
                </p>
              </div>
              <div className="rounded-xl border border-[#F3E9DB] bg-white p-3">
                <p className="text-[11px] font-medium text-[#765F59]">GCash / Maya</p>
                <p className="mt-0.5 font-mono text-lg sm:text-xl font-bold text-[#4B77BE] tabular-nums">
                  {formatCentavos(ewalletToday)}
                </p>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Trial Balance Integrity Strip */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-xl border border-[#EBDCCB] bg-white p-4">
          <p className="text-xs font-medium text-[#765F59]">Total Debits</p>
          <p className="mt-1 font-mono text-xl font-bold text-[#2A1815] tabular-nums">
            {formatCentavos(trialBalance.totalDebitsCentavos)}
          </p>
          <p className="mt-0.5 text-[11px] text-[#765F59]">Philippine Pesos (PHP)</p>
        </div>

        <div className="rounded-xl border border-[#EBDCCB] bg-white p-4">
          <p className="text-xs font-medium text-[#765F59]">Total Credits</p>
          <p className="mt-1 font-mono text-xl font-bold text-[#2A1815] tabular-nums">
            {formatCentavos(trialBalance.totalCreditsCentavos)}
          </p>
          <p className="mt-0.5 text-[11px] text-[#765F59]">Philippine Pesos (PHP)</p>
        </div>

        <div className="rounded-xl border border-[#EBDCCB] bg-white p-4">
          <p className="text-xs font-medium text-[#765F59]">Trial Balance Variance</p>
          <div className="mt-1 flex items-center gap-1.5">
            <ShieldCheck
              className={`h-5 w-5 ${trialBalance.isBalanced ? 'text-[#15803D]' : 'text-[#B91C1C]'}`}
            />
            <span
              className={`font-mono text-xl font-bold tabular-nums ${
                trialBalance.isBalanced ? 'text-[#15803D]' : 'text-[#B91C1C]'
              }`}
            >
              {formatCentavos(trialBalance.varianceCentavos)}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-[#15803D]">
            {trialBalance.isBalanced ? 'Zero-sum invariant verified' : 'Imbalance detected'}
          </p>
        </div>

        <div className="rounded-xl border border-[#EBDCCB] bg-white p-4">
          <p className="text-xs font-medium text-[#765F59]">Offline Queue</p>
          <p
            className={`mt-1 font-mono text-xl font-bold tabular-nums ${
              conflictCount > 0
                ? 'text-[#B91C1C]'
                : pendingCount > 0
                  ? 'text-[#B45309]'
                  : 'text-[#15803D]'
            }`}
          >
            {conflictCount > 0
              ? `${conflictCount} Conflict${conflictCount > 1 ? 's' : ''}`
              : pendingCount > 0
                ? `${pendingCount} Pending`
                : 'All Synced'}
          </p>
          <p className="mt-0.5 text-[11px] text-[#765F59]">
            {journals.length} immutable journal entries
          </p>
        </div>
      </div>

      {/* Sub-tab 1: Chart of Accounts + Immutable Journal Log */}
      {subTab === 'ledger' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
          {/* Chart of Accounts */}
          <div className="lg:col-span-5 overflow-hidden rounded-xl border border-[#EBDCCB] bg-white">
            <div className="border-b border-[#F3E9DB] px-5 py-3.5">
              <h2 className="font-display text-lg font-bold text-[#2A1815]">Chart of Accounts</h2>
              <p className="text-xs text-[#765F59]">Real-time balances from posted journal lines</p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#F3E9DB] bg-[#F9F3E9] text-[#765F59]">
                    <th className="px-4 py-2.5 font-semibold">Account</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DB]">
                  {accounts.map((a) => (
                    <tr key={a.code} className="hover:bg-[#FFFDF7]">
                      <td className="px-4 py-2.5">
                        <div className="flex items-baseline gap-2">
                          <span className="font-mono font-bold text-[#4B77BE]">{a.code}</span>
                          <span className="font-semibold text-[#2A1815]">{a.name}</span>
                        </div>
                        <p className="text-[11px] capitalize text-[#765F59]">
                          {a.type} · Normal {a.normalBalance}
                        </p>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-[#2A1815] tabular-nums">
                        {formatCentavos(a.balanceCentavos)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Immutable Journal Entries */}
          <div className="lg:col-span-7 overflow-hidden rounded-xl border border-[#EBDCCB] bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F3E9DB] px-5 py-3.5">
              <div>
                <h2 className="font-display text-lg font-bold text-[#2A1815]">
                  Immutable General Journal
                </h2>
                <p className="text-xs text-[#765F59]">
                  Click any journal entry to inspect balanced debit &amp; credit legs
                </p>
              </div>
              <select
                value={eventFilter}
                onChange={(e) => setEventFilter(e.target.value as any)}
                className="rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-2.5 py-1.5 text-xs font-medium text-[#2A1815]"
              >
                <option value="all">All Event Types</option>
                {Object.entries(EVENT_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div className="divide-y divide-[#F3E9DB]">
              {filteredJournals.map((je) => {
                const isOpen = Boolean(expandedIds[je.id]);
                const entryDebits = je.lines.reduce((s, l) => s + l.debitCentavos, 0);
                return (
                  <div key={je.id} className="bg-white">
                    <button
                      type="button"
                      onClick={() => toggleExpand(je.id)}
                      className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left hover:bg-[#FFFDF7] cursor-pointer"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        {isOpen ? (
                          <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-[#4B77BE]" />
                        ) : (
                          <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-[#765F59]" />
                        )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span className="font-mono font-bold text-[#9E1B24]">{je.entryNumber}</span>
                            <span className="text-[#765F59]">·</span>
                            <span className="font-semibold text-[#4B77BE]">
                              {EVENT_LABELS[je.eventType]}
                            </span>
                            <span className="text-[#765F59]">·</span>
                            <span className="font-mono text-[11px] text-[#765F59]">
                              {je.referenceCode}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-xs text-[#2A1815]">{je.description}</p>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <p className="font-mono text-xs font-bold text-[#2A1815] tabular-nums">
                          {formatCentavos(entryDebits)}
                        </p>
                        <p className="font-mono text-[10px] text-[#765F59]">
                          {new Date(je.createdAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>
                      </div>
                    </button>

                    {isOpen && (
                      <div className="border-t border-[#F3E9DB] bg-[#FFFDF7] px-5 py-3">
                        <table className="w-full text-left text-xs">
                          <thead>
                            <tr className="text-[#765F59]">
                              <th className="pb-1.5 font-medium">Account &amp; Memo</th>
                              <th className="pb-1.5 text-right font-medium">Debit</th>
                              <th className="pb-1.5 text-right font-medium">Credit</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#F3E9DB]">
                            {je.lines.map((line) => (
                              <tr key={line.id}>
                                <td className="py-1.5 pr-3">
                                  <span className="font-mono text-[11px] font-semibold text-[#4B77BE]">
                                    {line.accountCode}
                                  </span>{' '}
                                  <span className="font-medium text-[#2A1815]">{line.accountName}</span>
                                  <p className="text-[11px] text-[#765F59]">{line.memo}</p>
                                </td>
                                <td className="py-1.5 text-right font-mono tabular-nums text-[#2A1815]">
                                  {line.debitCentavos > 0 ? formatCentavos(line.debitCentavos) : '—'}
                                </td>
                                <td className="py-1.5 text-right font-mono tabular-nums text-[#2A1815]">
                                  {line.creditCentavos > 0 ? formatCentavos(line.creditCentavos) : '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Sub-tab 2: Offline Outbox & ACID Sync Conflict Resolver */}
      {subTab === 'sync' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
          {/* Left 7 cols: Active IndexedDB Outbox & Conflict Cards */}
          <div className="lg:col-span-7 space-y-4">
            <div className="flex items-center justify-between rounded-xl border border-[#EBDCCB] bg-white px-5 py-4">
              <div>
                <h2 className="font-display text-lg font-bold text-[#2A1815]">
                  Offline Sync Queue
                </h2>
                <p className="text-xs text-[#765F59]">
                  Idempotent UUID-keyed transactions queued while disconnected.
                </p>
              </div>
              <button
                type="button"
                disabled={isOffline || isSyncing || pendingCount === 0}
                onClick={() => void onSyncNow()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#4B77BE] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#3B64A6] disabled:opacity-45 cursor-pointer disabled:cursor-not-allowed"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                {isSyncing ? 'Syncing...' : 'Replay Pending Queue'}
              </button>
            </div>

            {outbox.length === 0 ? (
              <div className="rounded-xl border border-[#EBDCCB] bg-white p-10 text-center">
                <CheckCircle2 className="mx-auto h-8 w-8 text-[#15803D]" />
                <p className="mt-2 text-sm font-bold text-[#2A1815]">Outbox is empty &amp; synchronized</p>
                <p className="mt-1 text-xs text-[#765F59]">
                  Toggle <strong>Simulate Offline</strong> in the top bar and ring up a sale on Counter POS to test IndexedDB queueing and ACID conflict resolution.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {outbox.map((m) => {
                  const isConflict = m.status === 'conflict';
                  return (
                    <div
                      key={m.id}
                      className={`rounded-xl border bg-white p-5 ${
                        isConflict ? 'border-[#9E1B24]/50' : 'border-[#EBDCCB]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-4">
                        <div>
                          <div className="flex items-center gap-2 text-xs">
                            {isConflict && <AlertOctagon className="h-4 w-4 text-[#B91C1C]" />}
                            <span
                              className={`font-semibold ${
                                isConflict ? 'text-[#B91C1C]' : 'text-[#B45309]'
                              }`}
                            >
                              {isConflict ? 'HTTP 409 ACID Stock Conflict' : 'Pending Sync'}
                            </span>
                            <span className="text-[#765F59]">·</span>
                            <span className="font-mono text-[11px] text-[#765F59]">
                              {m.idempotencyKey.slice(0, 12)}...
                            </span>
                          </div>
                          <p className="mt-1 text-sm font-bold text-[#2A1815]">{m.summary}</p>
                        </div>
                        <span className="font-mono text-sm font-bold text-[#9E1B24] tabular-nums">
                          {formatCentavos(m.totalCentavos)}
                        </span>
                      </div>

                      {isConflict && (
                        <div className="mt-3 space-y-3 rounded-xl bg-[#F9F3E9] p-3.5">
                          <p className="text-xs font-semibold text-[#9E1B24]">{m.conflictMessage}</p>

                          {m.conflictDetails && m.conflictDetails.length > 0 && (
                            <div className="space-y-1.5 text-xs">
                              {m.conflictDetails.map((d) => (
                                <div
                                  key={d.productId}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 font-mono text-[11px] tabular-nums"
                                >
                                  <span className="font-sans font-semibold text-[#2A1815]">
                                    {d.name} ({d.sku})
                                  </span>
                                  <span>
                                    Need <strong>{d.requestedQty}</strong> · Walk-In:{' '}
                                    <strong className="text-[#B91C1C]">{d.availableWalkIn}</strong> · Online:{' '}
                                    <strong className="text-[#4B77BE]">{d.availableOnline}</strong>
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            {m.conflictDetails?.some(
                              (d) => d.availableOnline >= Math.max(1, d.requestedQty - d.availableWalkIn)
                            ) && (
                              <button
                                type="button"
                                disabled={isOffline}
                                onClick={() => void onResolveByReallocating(m)}
                                className="rounded-lg bg-[#9E1B24] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#82141C] disabled:opacity-45 cursor-pointer"
                              >
                                Reallocate Online Pool &amp; Retry
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isOffline}
                              onClick={() => void onRetryMutation(m)}
                              className="rounded-lg border border-[#4B77BE] bg-white px-3 py-1.5 text-xs font-semibold text-[#4B77BE] hover:bg-[#4B77BE]/5 disabled:opacity-45 cursor-pointer"
                            >
                              Retry Sync
                            </button>
                            <button
                              type="button"
                              onClick={() => void onDiscardMutation(m.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#EBDCCB] bg-white px-3 py-1.5 text-xs font-semibold text-[#765F59] hover:text-[#B91C1C] cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" />
                              Discard Offline Draft
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right 5 cols: Interactive Offline Conflict Test Harness */}
          <div className="lg:col-span-5 rounded-xl border border-[#EBDCCB] bg-white p-5 space-y-4">
            <div className="flex items-center gap-2 border-b border-[#F3E9DB] pb-3">
              <Zap className="h-4.5 w-4.5 text-[#9E1B24]" />
              <h2 className="font-display text-lg font-bold text-[#2A1815]">
                ACID Conflict Simulator
              </h2>
            </div>

            <p className="text-xs leading-relaxed text-[#765F59]">
              Verify dual-client offline resilience without two physical tablets:
            </p>
            <ol className="list-decimal space-y-1.5 pl-4 text-xs text-[#2A1815]">
              <li>
                Turn on <strong>Simulate Offline</strong> in the top header.
              </li>
              <li>
                Ring up a walk-in sale (e.g., <em>Ube &amp; Keso</em>) on <strong>Counter POS</strong> — it commits to IndexedDB locally.
              </li>
              <li>
                Click <strong>Simulate Terminal-2 Sale</strong> below to deplete the server&apos;s walk-in stock behind the scenes.
              </li>
              <li>
                Turn <strong>Simulate Offline</strong> off to replay the queue and resolve the HTTP 409 ACID conflict!
              </li>
            </ol>

            <div className="space-y-2.5 rounded-xl bg-[#F9F3E9] p-4">
              <label className="block text-xs font-semibold text-[#2A1815]">
                Target Flavor for Terminal-2 Depletion
              </label>
              <select
                value={simProductId}
                onChange={(e) => setSimProductId(e.target.value)}
                className="w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 text-xs text-[#2A1815]"
              >
                {singleRolls.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.sku})
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={simRunning}
                onClick={handleSimulateConflict}
                className="w-full rounded-lg bg-[#2A1815] py-2.5 text-xs font-semibold text-white hover:bg-[#432924] disabled:opacity-45 cursor-pointer"
              >
                {simRunning ? 'Simulating Terminal 2...' : 'Simulate Terminal-2 Concurrent Sale'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sub-tab 3: Production PostgreSQL DDL & Trigger Reference */}
      {subTab === 'postgres' && (
        <div className="overflow-hidden rounded-xl border border-[#EBDCCB] bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#F3E9DB] px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Database className="h-4.5 w-4.5 text-[#4B77BE]" />
              <div>
                <h2 className="font-display text-lg font-bold text-[#2A1815]">
                  PostgreSQL Production DDL &amp; Immutable Ledger Triggers
                </h2>
                <p className="text-xs text-[#765F59]">
                  Strict INTEGER/BIGINT centavo constraints, combo auto-lockout view, and deferred zero-sum verification triggers
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleCopySql}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-3 py-1.5 text-xs font-semibold text-[#4B77BE] hover:bg-[#F9F3E9] cursor-pointer"
            >
              {copiedSql ? <Check className="h-3.5 w-3.5 text-[#15803D]" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedSql ? 'Copied SQL' : 'Copy PostgreSQL DDL'}
            </button>
          </div>
          <pre className="max-h-[600px] overflow-auto bg-[#231815] p-5 font-mono text-xs leading-relaxed text-[#FFFDF7]">
            <code>{POSTGRESQL_DDL_REFERENCE}</code>
          </pre>
        </div>
      )}
    </div>
  );
};
