import React, { useMemo, useState } from 'react';
import { ChefHat, Plus, Snowflake, Trash2, X } from 'lucide-react';
import {
  formatCentavos,
  type EffectiveStockMap,
  type Product,
} from '../shared/types.ts';

interface KitchenRowDraft {
  key: string;
  productId: string;
  walkInAllocated: number;
  onlineAllocated: number;
  shelfLifeHours: number;
  notes: string;
}

interface KitchenBatchModalProps {
  open: boolean;
  products: Product[];
  effectiveStock: EffectiveStockMap;
  operatorName: string;
  onClose: () => void;
  onSubmitRun: (input: {
    runLabel: string;
    entries: {
      productId: string;
      walkInAllocated: number;
      onlineAllocated: number;
      shelfLifeHours: number;
      unitCostCentavos?: number;
      notes?: string;
    }[];
  }) => Promise<boolean>;
}

function makeRowKey(): string {
  return `krow-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export const KitchenBatchModal: React.FC<KitchenBatchModalProps> = ({
  open,
  products,
  effectiveStock,
  operatorName,
  onClose,
  onSubmitRun,
}) => {
  const singleRolls = useMemo(
    () => products.filter((p) => p.category === 'single_roll'),
    [products]
  );

  const productMap = useMemo(
    () => new Map(singleRolls.map((p) => [p.id, p])),
    [singleRolls]
  );

  const [runLabel, setRunLabel] = useState('Midday Chiller Restock');
  const [submitting, setSubmitting] = useState(false);

  const buildInitialRows = (): KitchenRowDraft[] => {
    const locked = singleRolls.filter((p) => (effectiveStock.walkIn[p.id] ?? 0) <= 2);
    const seedList = (locked.length > 0 ? locked : singleRolls).slice(0, 3);
    return seedList.map((p) => ({
      key: makeRowKey(),
      productId: p.id,
      walkInAllocated: 8,
      onlineAllocated: 4,
      shelfLifeHours: p.defaultShelfLifeHours,
      notes: '',
    }));
  };

  const [rows, setRows] = useState<KitchenRowDraft[]>(buildInitialRows);

  if (!open) return null;

  const totalWalkIn = rows.reduce((s, r) => s + Math.max(0, r.walkInAllocated), 0);
  const totalOnline = rows.reduce((s, r) => s + Math.max(0, r.onlineAllocated), 0);
  const totalRolls = totalWalkIn + totalOnline;
  const totalCostCentavos = rows.reduce((s, r) => {
    const prod = productMap.get(r.productId);
    const qty = Math.max(0, r.walkInAllocated) + Math.max(0, r.onlineAllocated);
    return s + qty * (prod?.unitCostCentavos ?? 13500);
  }, 0);

  const applySplitPreset = (preset: '60_40' | '100_walkin' | '50_50') => {
    setRows((prev) =>
      prev.map((row) => {
        const total = Math.max(2, row.walkInAllocated + row.onlineAllocated);
        if (preset === '100_walkin') {
          return { ...row, walkInAllocated: total, onlineAllocated: 0 };
        }
        if (preset === '50_50') {
          const half = Math.ceil(total / 2);
          return { ...row, walkInAllocated: half, onlineAllocated: total - half };
        }
        const walkIn = Math.round(total * 0.6);
        return { ...row, walkInAllocated: walkIn, onlineAllocated: total - walkIn };
      })
    );
  };

  const loadLockedFlavors = () => {
    const locked = singleRolls.filter((p) => (effectiveStock.walkIn[p.id] ?? 0) <= 0);
    if (locked.length === 0) return;
    setRunLabel('Auto-Lockout Emergency Chiller Replenishment');
    setRows(
      locked.map((p) => ({
        key: makeRowKey(),
        productId: p.id,
        walkInAllocated: 10,
        onlineAllocated: 2,
        shelfLifeHours: p.defaultShelfLifeHours,
        notes: 'Unlock POS',
      }))
    );
  };

  const addFlavorRow = () => {
    const usedIds = new Set(rows.map((r) => r.productId));
    const nextProd = singleRolls.find((p) => !usedIds.has(p.id)) ?? singleRolls[0];
    if (!nextProd) return;
    setRows((prev) => [
      ...prev,
      {
        key: makeRowKey(),
        productId: nextProd.id,
        walkInAllocated: 8,
        onlineAllocated: 4,
        shelfLifeHours: nextProd.defaultShelfLifeHours,
        notes: '',
      },
    ]);
  };

  const updateRow = (key: string, patch: Partial<KitchenRowDraft>) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };

  const removeRow = (key: string) => {
    setRows((prev) => (prev.length > 1 ? prev.filter((r) => r.key !== key) : prev));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validEntries = rows
      .filter((r) => r.walkInAllocated + r.onlineAllocated > 0)
      .map((r) => {
        const prod = productMap.get(r.productId);
        return {
          productId: r.productId,
          walkInAllocated: Math.max(0, Math.trunc(r.walkInAllocated)),
          onlineAllocated: Math.max(0, Math.trunc(r.onlineAllocated)),
          shelfLifeHours: Math.max(2, Math.min(72, Math.trunc(r.shelfLifeHours))),
          unitCostCentavos: prod?.unitCostCentavos,
          notes: r.notes.trim() || undefined,
        };
      });

    if (validEntries.length === 0) return;
    setSubmitting(true);
    try {
      const ok = await onSubmitRun({
        runLabel: runLabel.trim() || 'Kitchen Production Run',
        entries: validEntries,
      });
      if (ok) {
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const lockedCount = singleRolls.filter((p) => (effectiveStock.walkIn[p.id] ?? 0) <= 0).length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2A1815]/55 p-3 sm:p-5">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#EBDCCB] bg-[#FFFDF7] shadow-2xl">
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[#EBDCCB] bg-[#F9F3E9] px-5 py-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#9E1B24] text-white">
              <ChefHat className="h-5 w-5" />
            </div>
            <div>
              <p className="text-[11px] font-semibold tracking-wide text-[#4B77BE]">
                Kitchen Lead · Chiller Production Sheet ({operatorName})
              </p>
              <h2 className="font-display text-xl font-bold text-[#9E1B24]">
                Add New Production Batches
              </h2>
              <p className="mt-0.5 text-xs text-[#765F59]">
                Log multiple chilled crepe roll flavors in one atomic run with automatic Finished Goods Inventory capitalization.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#765F59] hover:bg-white cursor-pointer"
            aria-label="Close kitchen batch modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Sheet Form */}
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {/* Run Label + Quick Allocation Presets */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-12 md:items-end">
              <div className="md:col-span-5">
                <label className="block text-xs font-semibold text-[#2A1815]">
                  Kitchen Run Label
                </label>
                <input
                  type="text"
                  required
                  value={runLabel}
                  onChange={(e) => setRunLabel(e.target.value)}
                  placeholder="e.g. Afternoon Chiller Restock #2"
                  className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 text-xs text-[#2A1815] focus:border-[#4B77BE] focus:outline-none"
                />
              </div>

              <div className="md:col-span-7 flex flex-wrap items-center gap-2 md:justify-end">
                <span className="text-[11px] font-semibold text-[#765F59]">Quick Split:</span>
                <button
                  type="button"
                  onClick={() => applySplitPreset('60_40')}
                  className="rounded-lg border border-[#EBDCCB] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#2A1815] hover:bg-[#F9F3E9] whitespace-nowrap cursor-pointer"
                >
                  60 / 40 Walk-In
                </button>
                <button
                  type="button"
                  onClick={() => applySplitPreset('50_50')}
                  className="rounded-lg border border-[#EBDCCB] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#2A1815] hover:bg-[#F9F3E9] whitespace-nowrap cursor-pointer"
                >
                  50 / 50 Balanced
                </button>
                <button
                  type="button"
                  onClick={() => applySplitPreset('100_walkin')}
                  className="rounded-lg border border-[#EBDCCB] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#9E1B24] hover:bg-[#F9F3E9] whitespace-nowrap cursor-pointer"
                >
                  100% Walk-In
                </button>
                {lockedCount > 0 && (
                  <button
                    type="button"
                    onClick={loadLockedFlavors}
                    className="rounded-lg border border-[#9E1B24]/30 bg-[#9E1B24]/10 px-2.5 py-1.5 text-[11px] font-semibold text-[#9E1B24] hover:bg-[#9E1B24]/15 whitespace-nowrap cursor-pointer"
                  >
                    Fill {lockedCount} Auto-Locked SKU{lockedCount > 1 ? 's' : ''}
                  </button>
                )}
              </div>
            </div>

            {/* Multi-Flavor Batch Table */}
            <div className="overflow-hidden rounded-xl border border-[#EBDCCB] bg-white">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#F3E9DB] bg-[#F9F3E9] text-[#765F59]">
                      <th className="px-3.5 py-2.5 font-semibold">Crepe Roll Flavor</th>
                      <th className="px-2.5 py-2.5 text-center font-semibold">Walk-In</th>
                      <th className="px-2.5 py-2.5 text-center font-semibold">Online</th>
                      <th className="px-2.5 py-2.5 text-center font-semibold">Shelf (hrs)</th>
                      <th className="px-2.5 py-2.5 font-semibold">Tray Note</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Cost</th>
                      <th className="px-2.5 py-2.5 text-center font-semibold">
                        <span className="sr-only">Remove</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F3E9DB]">
                    {rows.map((row) => {
                      const prod = productMap.get(row.productId);
                      const currWalkIn = effectiveStock.walkIn[row.productId] ?? 0;
                      const currOnline = effectiveStock.online[row.productId] ?? 0;
                      const rowQty = Math.max(0, row.walkInAllocated) + Math.max(0, row.onlineAllocated);
                      const rowCost = rowQty * (prod?.unitCostCentavos ?? 13500);
                      return (
                        <tr key={row.key}>
                          <td className="px-3.5 py-2.5 min-w-[210px]">
                            <select
                              value={row.productId}
                              onChange={(e) => {
                                const nextProd = productMap.get(e.target.value);
                                updateRow(row.key, {
                                  productId: e.target.value,
                                  shelfLifeHours: nextProd?.defaultShelfLifeHours ?? row.shelfLifeHours,
                                });
                              }}
                              className="w-full rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-2.5 py-1.5 text-xs font-semibold text-[#2A1815] focus:border-[#4B77BE] focus:outline-none"
                            >
                              {singleRolls.map((p) => {
                                const w = effectiveStock.walkIn[p.id] ?? 0;
                                return (
                                  <option key={p.id} value={p.id}>
                                    {p.name} ({w === 0 ? 'LOCKED · 0 walk-in' : `${w} walk-in`})
                                  </option>
                                );
                              })}
                            </select>
                            <p className="mt-1 font-mono text-[10px] text-[#765F59] tabular-nums">
                              Current: {currWalkIn} walk-in · {currOnline} online
                            </p>
                          </td>
                          <td className="px-2.5 py-2.5">
                            <input
                              type="number"
                              min={0}
                              max={300}
                              value={row.walkInAllocated}
                              onChange={(e) =>
                                updateRow(row.key, {
                                  walkInAllocated: Math.max(0, Math.min(300, Number(e.target.value) || 0)),
                                })
                              }
                              className="w-18 rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-2 py-1.5 text-center font-mono text-xs font-bold text-[#9E1B24] tabular-nums focus:border-[#4B77BE] focus:outline-none"
                            />
                          </td>
                          <td className="px-2.5 py-2.5">
                            <input
                              type="number"
                              min={0}
                              max={300}
                              value={row.onlineAllocated}
                              onChange={(e) =>
                                updateRow(row.key, {
                                  onlineAllocated: Math.max(0, Math.min(300, Number(e.target.value) || 0)),
                                })
                              }
                              className="w-18 rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-2 py-1.5 text-center font-mono text-xs font-bold text-[#4B77BE] tabular-nums focus:border-[#4B77BE] focus:outline-none"
                            />
                          </td>
                          <td className="px-2.5 py-2.5">
                            <input
                              type="number"
                              min={2}
                              max={72}
                              value={row.shelfLifeHours}
                              onChange={(e) =>
                                updateRow(row.key, {
                                  shelfLifeHours: Math.max(2, Math.min(72, Number(e.target.value) || 18)),
                                })
                              }
                              className="w-16 rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-2 py-1.5 text-center font-mono text-xs tabular-nums focus:border-[#4B77BE] focus:outline-none"
                            />
                          </td>
                          <td className="px-2.5 py-2.5 min-w-[140px]">
                            <input
                              type="text"
                              value={row.notes}
                              onChange={(e) => updateRow(row.key, { notes: e.target.value })}
                              placeholder="Chiller Tray #"
                              className="w-full rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-2.5 py-1.5 text-xs text-[#2A1815] focus:border-[#4B77BE] focus:outline-none"
                            />
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-xs font-semibold text-[#2A1815] tabular-nums whitespace-nowrap">
                            {formatCentavos(rowCost)}
                          </td>
                          <td className="px-2.5 py-2.5 text-center">
                            <button
                              type="button"
                              disabled={rows.length <= 1}
                              onClick={() => removeRow(row.key)}
                              className="rounded-md p-1 text-[#765F59] hover:bg-[#F9F3E9] hover:text-[#9E1B24] disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                              aria-label="Remove flavor row"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between border-t border-[#F3E9DB] bg-[#FFFDF7] px-4 py-2.5">
                <button
                  type="button"
                  onClick={addFlavorRow}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#4B77BE] hover:underline cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Another Crepe Roll Flavor
                </button>
                <span className="inline-flex items-center gap-1 text-[11px] text-[#765F59]">
                  <Snowflake className="h-3.5 w-3.5 text-[#4B77BE]" />
                  FEFO timestamps start upon commit
                </span>
              </div>
            </div>
          </div>

          {/* Sticky Footer with Capitalization Summary */}
          <div className="flex flex-col gap-3 border-t border-[#EBDCCB] bg-[#F9F3E9] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5 text-xs">
              <div className="flex flex-wrap items-center gap-3 font-semibold text-[#2A1815]">
                <span>
                  Total: <span className="font-mono tabular-nums">{totalRolls} rolls</span>
                </span>
                <span className="text-[#9E1B24]">
                  Walk-In: <span className="font-mono tabular-nums">{totalWalkIn}</span>
                </span>
                <span className="text-[#4B77BE]">
                  Online: <span className="font-mono tabular-nums">{totalOnline}</span>
                </span>
              </div>
              <p className="font-mono text-[11px] text-[#765F59] tabular-nums">
                Double-Entry Capitalization: DR 1200 Finished Goods / CR 3010 Clearing ={' '}
                <strong className="text-[#2A1815]">{formatCentavos(totalCostCentavos)}</strong>
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-[#EBDCCB] bg-white px-4 py-2.5 text-xs font-semibold text-[#765F59] hover:text-[#2A1815] whitespace-nowrap cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || totalRolls <= 0}
                className="inline-flex items-center gap-2 rounded-xl bg-[#9E1B24] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#82141C] disabled:opacity-45 whitespace-nowrap cursor-pointer"
              >
                <ChefHat className="h-4 w-4" />
                {submitting
                  ? 'Posting Kitchen Run...'
                  : `Commit ${rows.length} Batch${rows.length > 1 ? 'es' : ''} (${totalRolls} Rolls)`}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
