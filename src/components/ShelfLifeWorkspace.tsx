import React, { useMemo, useState } from 'react';
import { AlertTriangle, ChefHat, Clock, Snowflake, Trash2, X } from 'lucide-react';
import {
  formatCentavos,
  getShelfLifeStatus,
  type Product,
  type ProductionBatch,
  type ShelfLifeTier,
} from '../shared/types.ts';

interface ShelfLifeWorkspaceProps {
  products: Product[];
  batches: ProductionBatch[];
  nowMs: number;
  onDisposeSpoilage: (
    batchId: string,
    pool: 'all' | 'walk_in' | 'online',
    reason: string
  ) => Promise<boolean>;
  onOpenKitchenModal: () => void;
}

export const ShelfLifeWorkspace: React.FC<ShelfLifeWorkspaceProps> = ({
  products,
  batches,
  nowMs,
  onDisposeSpoilage,
  onOpenKitchenModal,
}) => {
  const [tierFilter, setTierFilter] = useState<'all' | ShelfLifeTier>('all');
  const [showEmptyBatches, setShowEmptyBatches] = useState(false);
  const [disposeTarget, setDisposeTarget] = useState<ProductionBatch | null>(null);
  const [disposePool, setDisposePool] = useState<'all' | 'walk_in' | 'online'>('all');
  const [disposeReason, setDisposeReason] = useState('Exceeded chilled fresh-cream shelf-life window');
  const [disposing, setDisposing] = useState(false);

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const enrichedBatches = useMemo(() => {
    return batches
      .map((b) => {
        const status = getShelfLifeStatus(b.expiresAt, nowMs);
        const remainingTotal = b.walkInRemaining + b.onlineRemaining;
        return { batch: b, status, remainingTotal };
      })
      .sort((a, b) => a.status.msRemaining - b.status.msRemaining);
  }, [batches, nowMs]);

  const activeEnriched = useMemo(
    () => enrichedBatches.filter((item) => item.remainingTotal > 0),
    [enrichedBatches]
  );

  const expiredUnits = useMemo(
    () =>
      activeEnriched
        .filter((i) => i.status.tier === 'expired')
        .reduce((s, i) => s + i.remainingTotal, 0),
    [activeEnriched]
  );

  const expiredCostCentavos = useMemo(
    () =>
      activeEnriched
        .filter((i) => i.status.tier === 'expired')
        .reduce((s, i) => s + i.remainingTotal * i.batch.unitCostCentavos, 0),
    [activeEnriched]
  );

  const expiringSoonUnits = useMemo(
    () =>
      activeEnriched
        .filter((i) => i.status.tier === 'expiring_soon')
        .reduce((s, i) => s + i.remainingTotal, 0),
    [activeEnriched]
  );

  const peakFreshUnits = useMemo(
    () =>
      activeEnriched
        .filter((i) => i.status.tier === 'peak_chilled' || i.status.tier === 'fresh')
        .reduce((s, i) => s + i.remainingTotal, 0),
    [activeEnriched]
  );

  const totalSpoiledLogged = useMemo(
    () => batches.reduce((s, b) => s + b.spoiledQuantity, 0),
    [batches]
  );

  const filtered = useMemo(() => {
    return enrichedBatches.filter((item) => {
      if (!showEmptyBatches && item.remainingTotal <= 0) return false;
      if (tierFilter !== 'all' && item.status.tier !== tierFilter) return false;
      return true;
    });
  }, [enrichedBatches, showEmptyBatches, tierFilter]);

  const handleConfirmDispose = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disposeTarget) return;
    setDisposing(true);
    try {
      const ok = await onDisposeSpoilage(disposeTarget.id, disposePool, disposeReason.trim());
      if (ok) {
        setDisposeTarget(null);
      }
    } finally {
      setDisposing(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-semibold tracking-wide text-[#4B77BE]">
            Cold-Chain Freshness · FEFO Priority &amp; Shrinkage Accounting
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#9E1B24]">
            stock shelf life monitor
          </h1>
          <p className="mt-0.5 text-sm text-[#765F59]">
            First-Expired, First-Out (FEFO) chilled batch tracking. Expired batches auto-lock on POS and clear formally via 5020-Spoilage Expense.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-[#765F59] cursor-pointer">
            <input
              type="checkbox"
              checked={showEmptyBatches}
              onChange={(e) => setShowEmptyBatches(e.target.checked)}
              className="rounded border-[#EBDCCB] accent-[#9E1B24]"
            />
            Show depleted / fully disposed trays
          </label>
          <button
            type="button"
            onClick={onOpenKitchenModal}
            className="inline-flex items-center gap-2 rounded-xl bg-[#4B77BE] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#3A62A3] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ChefHat className="h-4 w-4" />
            Kitchen Lead: Add Batches
          </button>
        </div>
      </div>

      {/* Freshness KPI Strip */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-xl border border-[#EBDCCB] bg-white p-4">
          <p className="text-xs font-medium text-[#765F59]">Peak &amp; Fresh Chilled</p>
          <p className="mt-1 font-mono text-2xl font-bold text-[#15803D] tabular-nums">
            {peakFreshUnits}
          </p>
          <p className="mt-0.5 text-[11px] text-[#765F59]">Rolls inside optimal cold window</p>
        </div>

        <div className="rounded-xl border border-[#EBDCCB] bg-white p-4">
          <p className="text-xs font-medium text-[#765F59]">Expiring &lt; 3 Hours</p>
          <p className="mt-1 font-mono text-2xl font-bold text-[#B45309] tabular-nums">
            {expiringSoonUnits}
          </p>
          <p className="mt-0.5 text-[11px] text-[#765F59]">FEFO prioritized on next checkout</p>
        </div>

        <div className="rounded-xl border border-[#EBDCCB] bg-white p-4">
          <p className="text-xs font-medium text-[#765F59]">Expired — Awaiting Disposal</p>
          <p
            className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
              expiredUnits > 0 ? 'text-[#B91C1C]' : 'text-[#2A1815]'
            }`}
          >
            {expiredUnits}
          </p>
          <p className="mt-0.5 font-mono text-[11px] text-[#765F59] tabular-nums">
            Write-off cost: {formatCentavos(expiredCostCentavos)}
          </p>
        </div>

        <div className="rounded-xl border border-[#EBDCCB] bg-white p-4">
          <p className="text-xs font-medium text-[#765F59]">Spoilage Disposed Today</p>
          <p className="mt-1 font-mono text-2xl font-bold text-[#2A1815] tabular-nums">
            {totalSpoiledLogged}
          </p>
          <p className="mt-0.5 text-[11px] text-[#765F59]">Posted to 5020-Spoilage &amp; Shrink</p>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center rounded-lg border border-[#EBDCCB] bg-[#F9F3E9] p-1">
          {(
            [
              ['all', 'All Active Trays'],
              ['expired', `Expired (${activeEnriched.filter((i) => i.status.tier === 'expired').length})`],
              ['expiring_soon', `Expiring Soon (${activeEnriched.filter((i) => i.status.tier === 'expiring_soon').length})`],
              ['fresh', 'Fresh Window'],
              ['peak_chilled', 'Peak Chilled'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTierFilter(key)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tierFilter === key
                  ? 'bg-white text-[#9E1B24] shadow-xs'
                  : 'text-[#765F59] hover:text-[#2A1815]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 text-xs text-[#765F59]">
          <Snowflake className="h-3.5 w-3.5 text-[#4B77BE]" />
          <span>Chiller target: 2°C–4°C · Sorted soonest expiry first</span>
        </div>
      </div>

      {/* FEFO Batch Shelf-Life Data Grid */}
      <div className="overflow-hidden rounded-xl border border-[#EBDCCB] bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#F3E9DB] bg-[#F9F3E9] text-[#765F59]">
                <th className="px-4 py-3 font-semibold">Batch &amp; Flavor</th>
                <th className="px-3 py-3 font-semibold">Freshness Window</th>
                <th className="px-3 py-3 text-right font-semibold">Walk-In Left</th>
                <th className="px-3 py-3 text-right font-semibold">Online Left</th>
                <th className="px-3 py-3 text-right font-semibold">Unit Cost</th>
                <th className="px-3 py-3 text-right font-semibold">Spoiled</th>
                <th className="px-4 py-3 text-right font-semibold">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F3E9DB]">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-sm text-[#765F59]">
                    No batches match this freshness filter.
                  </td>
                </tr>
              ) : (
                filtered.map(({ batch, status, remainingTotal }) => {
                  const prod = productMap.get(batch.productId);
                  const isExpired = status.tier === 'expired';
                  const isSoon = status.tier === 'expiring_soon';
                  return (
                    <tr
                      key={batch.id}
                      className={isExpired && remainingTotal > 0 ? 'bg-[#9E1B24]/5' : 'hover:bg-[#FFFDF7]'}
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-[#4B77BE]">{batch.batchCode}</span>
                          <span className="text-[#765F59]">·</span>
                          <span className="font-semibold text-[#2A1815]">
                            {prod?.name ?? batch.productId}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-[#765F59]">
                          Prepared {new Date(batch.preparedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          {batch.notes ? ` · ${batch.notes}` : ''}
                        </p>
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {isExpired ? (
                            <AlertTriangle className="h-3.5 w-3.5 text-[#B91C1C]" />
                          ) : (
                            <Clock
                              className={`h-3.5 w-3.5 ${
                                isSoon ? 'text-[#B45309]' : 'text-[#15803D]'
                              }`}
                            />
                          )}
                          <span
                            className={`font-semibold ${
                              isExpired
                                ? 'text-[#B91C1C]'
                                : isSoon
                                  ? 'text-[#B45309]'
                                  : 'text-[#15803D]'
                            }`}
                          >
                            {status.label}
                          </span>
                        </div>
                        <p className="mt-0.5 font-mono text-[11px] text-[#765F59] tabular-nums">
                          {status.formattedRemaining} · Exp{' '}
                          {new Date(batch.expiresAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>
                      </td>
                      <td className="px-3 py-3 text-right font-mono font-bold text-[#2A1815] tabular-nums">
                        {batch.walkInRemaining}
                      </td>
                      <td className="px-3 py-3 text-right font-mono font-semibold text-[#4B77BE] tabular-nums">
                        {batch.onlineRemaining}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-[#765F59] tabular-nums">
                        {formatCentavos(batch.unitCostCentavos)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-[#765F59] tabular-nums">
                        {batch.spoiledQuantity}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {remainingTotal > 0 ? (
                          <button
                            type="button"
                            onClick={() => {
                              setDisposeTarget(batch);
                              setDisposePool('all');
                              setDisposeReason(
                                isExpired
                                  ? 'Exceeded chilled fresh-cream shelf-life window'
                                  : 'Damaged / quality control pull from chiller'
                              );
                            }}
                            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                              isExpired
                                ? 'bg-[#9E1B24] text-white hover:bg-[#82141C]'
                                : 'border border-[#EBDCCB] bg-white text-[#765F59] hover:border-[#9E1B24] hover:text-[#9E1B24]'
                            }`}
                          >
                            <Trash2 className="h-3 w-3" />
                            {isExpired ? 'Dispose & Post Spoilage' : 'Log Shrink'}
                          </button>
                        ) : (
                          <span className="text-[11px] text-[#765F59]">Cleared</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Spoilage Disposal & Formal Accounting Write-Off Modal */}
      {disposeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2A1815]/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#EBDCCB] bg-[#FFFDF7] p-6 shadow-2xl">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="font-display text-xl font-bold text-[#9E1B24]">
                  Dispose Batch &amp; Post Spoilage
                </h3>
                <p className="mt-0.5 font-mono text-xs text-[#765F59]">
                  {disposeTarget.batchCode} · {productMap.get(disposeTarget.productId)?.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDisposeTarget(null)}
                className="rounded-lg p-1 text-[#765F59] hover:bg-[#F9F3E9] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmDispose} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#2A1815]">
                  Select Pool to Dispose
                </label>
                <select
                  value={disposePool}
                  onChange={(e) => setDisposePool(e.target.value as 'all' | 'walk_in' | 'online')}
                  className="mt-1.5 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 text-xs focus:border-[#4B77BE] focus:outline-none"
                >
                  <option value="all">
                    All Remaining ({disposeTarget.walkInRemaining + disposeTarget.onlineRemaining} rolls)
                  </option>
                  {disposeTarget.walkInRemaining > 0 && (
                    <option value="walk_in">
                      Walk-In Pool Only ({disposeTarget.walkInRemaining} rolls)
                    </option>
                  )}
                  {disposeTarget.onlineRemaining > 0 && (
                    <option value="online">
                      Online Pool Only ({disposeTarget.onlineRemaining} rolls)
                    </option>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#2A1815]">Disposal Reason</label>
                <input
                  type="text"
                  required
                  value={disposeReason}
                  onChange={(e) => setDisposeReason(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 text-xs focus:border-[#4B77BE] focus:outline-none"
                />
              </div>

              {(() => {
                const units =
                  disposePool === 'all'
                    ? disposeTarget.walkInRemaining + disposeTarget.onlineRemaining
                    : disposePool === 'walk_in'
                      ? disposeTarget.walkInRemaining
                      : disposeTarget.onlineRemaining;
                const cost = units * disposeTarget.unitCostCentavos;
                return (
                  <div className="rounded-xl bg-[#F9F3E9] p-3.5 text-xs space-y-1">
                    <p className="font-semibold text-[#2A1815]">
                      Immutable Double-Entry Spoilage Journal (Zero Voids)
                    </p>
                    <div className="flex justify-between font-mono text-[11px] tabular-nums">
                      <span className="text-[#765F59]">DR 5020 Inventory Spoilage &amp; Shrink</span>
                      <span className="font-semibold text-[#9E1B24]">{formatCentavos(cost)}</span>
                    </div>
                    <div className="flex justify-between font-mono text-[11px] tabular-nums">
                      <span className="text-[#765F59]">CR 1200 Finished Goods Inventory</span>
                      <span className="font-semibold text-[#2A1815]">{formatCentavos(cost)}</span>
                    </div>
                  </div>
                );
              })()}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setDisposeTarget(null)}
                  className="rounded-lg border border-[#EBDCCB] bg-white px-4 py-2 text-xs font-semibold text-[#765F59] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={disposing}
                  className="rounded-lg bg-[#9E1B24] px-4 py-2 text-xs font-semibold text-white hover:bg-[#82141C] disabled:opacity-45 cursor-pointer"
                >
                  {disposing ? 'Posting Write-Off...' : 'Confirm Disposal & Post Journal'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
