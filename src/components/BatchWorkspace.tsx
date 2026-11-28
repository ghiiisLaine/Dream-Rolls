import React, { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ChefHat,
  Image as ImageIcon,
  Layers,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import {
  formatCentavos,
  type EffectiveStockMap,
  type Product,
  type ProductionBatch,
} from '../shared/types.ts';

interface BatchWorkspaceProps {
  products: Product[];
  batches: ProductionBatch[];
  effectiveStock: EffectiveStockMap;
  nowMs: number;
  onAllocateBatch: (input: {
    productId: string;
    walkInAllocated: number;
    onlineAllocated: number;
    shelfLifeHours: number;
    unitCostCentavos?: number;
    notes?: string;
  }) => Promise<boolean>;
  onReallocateBatch: (
    batchId: string,
    direction: 'online_to_walkin' | 'walkin_to_online',
    quantity: number
  ) => Promise<boolean>;
  onAddCustomProduct: (input: {
    sku: string;
    name: string;
    category: 'single_roll' | 'combo_box';
    retailPriceCentavos: number;
    unitCostCentavos: number;
    defaultShelfLifeHours: number;
    accentColor: string;
    components?: { componentProductId: string; requiredQty: number }[];
  }) => Promise<boolean>;
  onOpenKitchenModal: () => void;
}

export const BatchWorkspace: React.FC<BatchWorkspaceProps> = ({
  products,
  batches,
  effectiveStock,
  nowMs,
  onAllocateBatch,
  onReallocateBatch,
  onAddCustomProduct,
  onOpenKitchenModal,
}) => {
  const singleRolls = useMemo(
    () => products.filter((p) => p.category === 'single_roll'),
    [products]
  );
  const comboBoxes = useMemo(
    () => products.filter((p) => p.category === 'combo_box'),
    [products]
  );

  // Batch Allocation Form State
  const [selectedSkuId, setSelectedSkuId] = useState(singleRolls[4]?.id ?? singleRolls[0]?.id ?? '');
  const [batchTotal, setBatchTotal] = useState(12);
  const [walkInShare, setWalkInShare] = useState(8);
  const [shelfHours, setShelfHours] = useState(18);
  const [notes, setNotes] = useState('Fresh afternoon chilled crepe batch');
  const [allocating, setAllocating] = useState(false);

  // Custom SKU / Combo Editor Modal State
  const [showSkuModal, setShowSkuModal] = useState(false);
  const [showPosterModal, setShowPosterModal] = useState(false);
  const [skuCategory, setSkuCategory] = useState<'single_roll' | 'combo_box'>('single_roll');
  const [skuCode, setSkuCode] = useState('');
  const [skuName, setSkuName] = useState('');
  const [retailPesos, setRetailPesos] = useState('295');
  const [costPesos, setCostPesos] = useState('140');
  const [defaultShelf, setDefaultShelf] = useState('18');
  const [accentHex, setAccentHex] = useState('#9E1B24');
  const [comboComponents, setComboComponents] = useState<
    { componentProductId: string; requiredQty: number }[]
  >([{ componentProductId: singleRolls[0]?.id ?? '', requiredQty: 1 }]);
  const [savingSku, setSavingSku] = useState(false);

  const onlineShare = Math.max(0, batchTotal - walkInShare);

  const selectedProduct = singleRolls.find((p) => p.id === selectedSkuId);

  const totalWalkInUnits = singleRolls.reduce((s, p) => s + (effectiveStock.walkIn[p.id] ?? 0), 0);
  const totalOnlineUnits = singleRolls.reduce((s, p) => s + (effectiveStock.online[p.id] ?? 0), 0);

  const handleBatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSkuId || batchTotal <= 0) return;
    setAllocating(true);
    try {
      const ok = await onAllocateBatch({
        productId: selectedSkuId,
        walkInAllocated: walkInShare,
        onlineAllocated: onlineShare,
        shelfLifeHours: shelfHours,
        unitCostCentavos: selectedProduct?.unitCostCentavos,
        notes,
      });
      if (ok) {
        setNotes('');
      }
    } finally {
      setAllocating(false);
    }
  };

  const handleSaveCustomSku = async (e: React.FormEvent) => {
    e.preventDefault();
    const retailCentavos = Math.round(Number(retailPesos) * 100);
    const costCentavos = Math.round(Number(costPesos) * 100);
    if (!Number.isFinite(retailCentavos) || retailCentavos <= 0) return;

    setSavingSku(true);
    try {
      const ok = await onAddCustomProduct({
        sku: skuCode.trim().toUpperCase(),
        name: skuName.trim(),
        category: skuCategory,
        retailPriceCentavos: retailCentavos,
        unitCostCentavos: skuCategory === 'single_roll' ? Math.max(0, costCentavos) : 0,
        defaultShelfLifeHours: Math.max(4, Number(defaultShelf) || 18),
        accentColor: accentHex,
        components: skuCategory === 'combo_box' ? comboComponents : undefined,
      });
      if (ok) {
        setShowSkuModal(false);
        setSkuCode('');
        setSkuName('');
      }
    } finally {
      setSavingSku(false);
    }
  };

  // Find earliest unexpired batch per SKU that has stock in the source pool for quick reallocation
  const handleQuickTransfer = async (
    productId: string,
    direction: 'online_to_walkin' | 'walkin_to_online'
  ) => {
    const candidate = batches
      .filter((b) => {
        if (b.productId !== productId) return false;
        if (new Date(b.expiresAt).getTime() <= nowMs) return false;
        return direction === 'online_to_walkin' ? b.onlineRemaining > 0 : b.walkInRemaining > 0;
      })
      .sort((a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime())[0];

    if (!candidate) return;
    await onReallocateBatch(candidate.id, direction, 1);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-semibold tracking-wide text-[#4B77BE]">
            Back-Office · Dual-Pool Inventory &amp; Menu Architecture
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#9E1B24]">
            daily batch allocation
          </h1>
          <p className="mt-0.5 text-sm text-[#765F59]">
            Partition chilled crepe batches between Walk-In Counter and Online Pre-Order pools.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenKitchenModal}
            className="inline-flex items-center gap-2 rounded-xl bg-[#4B77BE] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#3A62A3] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ChefHat className="h-4 w-4" />
            Kitchen Lead: Add Batches
          </button>
          <button
            type="button"
            onClick={() => setShowPosterModal(true)}
            className="inline-flex items-center gap-2 rounded-xl border border-[#EBDCCB] bg-white px-3.5 py-2.5 text-xs font-semibold text-[#4B77BE] hover:bg-[#F9F3E9] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ImageIcon className="h-4 w-4" />
            Sta. Mesa Menu Board
          </button>
          <button
            type="button"
            onClick={() => setShowSkuModal(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-[#9E1B24] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#82141C] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            Add Custom Roll / Combo
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-xl border border-[#EBDCCB] bg-white p-4">
          <p className="text-xs font-medium text-[#765F59]">Walk-In Counter Pool</p>
          <p className="mt-1 font-mono text-2xl font-bold text-[#2A1815] tabular-nums">
            {totalWalkInUnits}
          </p>
          <p className="mt-0.5 text-[11px] text-[#15803D]">Unexpired sellable rolls</p>
        </div>

        <div className="rounded-xl border border-[#EBDCCB] bg-white p-4">
          <p className="text-xs font-medium text-[#765F59]">Online Pre-Order Pool</p>
          <p className="mt-1 font-mono text-2xl font-bold text-[#4B77BE] tabular-nums">
            {totalOnlineUnits}
          </p>
          <p className="mt-0.5 text-[11px] text-[#765F59]">Protected for IG / FB / Web</p>
        </div>

        {comboBoxes.slice(0, 2).map((combo) => {
          const cap = effectiveStock.walkIn[combo.id] ?? 0;
          return (
            <div key={combo.id} className="rounded-xl border border-[#EBDCCB] bg-white p-4">
              <p className="truncate text-xs font-medium text-[#765F59]">{combo.name}</p>
              <p
                className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
                  cap <= 0 ? 'text-[#B91C1C]' : 'text-[#9E1B24]'
                }`}
              >
                {cap} {cap === 1 ? 'box' : 'boxes'}
              </p>
              <p className="mt-0.5 truncate text-[11px] text-[#765F59]">
                {cap <= 0 ? 'Auto-locked on POS' : 'MIN(component walk-in stock)'}
              </p>
            </div>
          );
        })}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        {/* Left 5 cols: New Production Batch Partition Form */}
        <form
          onSubmit={handleBatchSubmit}
          className="lg:col-span-5 space-y-4 rounded-xl border border-[#EBDCCB] bg-white p-5"
        >
          <div className="flex items-center gap-2 border-b border-[#F3E9DB] pb-3">
            <Layers className="h-4.5 w-4.5 text-[#9E1B24]" />
            <h2 className="font-display text-lg font-bold text-[#2A1815]">
              Allocate Fresh Chilled Batch
            </h2>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#2A1815]">Crepe Roll Flavor</label>
            <select
              value={selectedSkuId}
              onChange={(e) => {
                setSelectedSkuId(e.target.value);
                const prod = singleRolls.find((p) => p.id === e.target.value);
                if (prod) setShelfHours(prod.defaultShelfLifeHours);
              }}
              className="mt-1.5 w-full rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-3 py-2 text-sm text-[#2A1815] focus:border-[#4B77BE] focus:outline-none"
            >
              {singleRolls.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.sku}) · Walk-in: {effectiveStock.walkIn[p.id] ?? 0}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#2A1815]">
                Total Rolls Produced
              </label>
              <input
                type="number"
                min={1}
                max={200}
                value={batchTotal}
                onChange={(e) => {
                  const val = Math.max(1, Math.min(200, Number(e.target.value) || 1));
                  setBatchTotal(val);
                  setWalkInShare((prev) => Math.min(val, prev));
                }}
                className="mt-1.5 w-full rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-3 py-2 font-mono text-sm tabular-nums focus:border-[#4B77BE] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#2A1815]">
                Chilled Shelf Life (hrs)
              </label>
              <input
                type="number"
                min={2}
                max={72}
                value={shelfHours}
                onChange={(e) => setShelfHours(Math.max(2, Number(e.target.value) || 18))}
                className="mt-1.5 w-full rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-3 py-2 font-mono text-sm tabular-nums focus:border-[#4B77BE] focus:outline-none"
              />
            </div>
          </div>

          {/* Interactive Pool Partition Slider */}
          <div className="rounded-xl bg-[#F9F3E9] p-4 space-y-3">
            <div className="flex items-center justify-between text-xs font-semibold">
              <span className="text-[#9E1B24]">
                Walk-In Counter: <span className="font-mono tabular-nums">{walkInShare}</span>
              </span>
              <span className="text-[#4B77BE]">
                Online Pre-Order: <span className="font-mono tabular-nums">{onlineShare}</span>
              </span>
            </div>

            <input
              type="range"
              min={0}
              max={batchTotal}
              value={walkInShare}
              onChange={(e) => setWalkInShare(Number(e.target.value))}
              className="w-full accent-[#9E1B24] cursor-pointer"
            />

            <div className="flex items-center justify-between text-[11px] text-[#765F59]">
              <span>
                Inventory Capitalization:{' '}
                <strong className="font-mono text-[#2A1815] tabular-nums">
                  {formatCentavos(batchTotal * (selectedProduct?.unitCostCentavos ?? 13500))}
                </strong>
              </span>
              <span className="font-mono">DR 1200 / CR 3010</span>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#2A1815]">Batch Notes</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Chiller Tray #2, fresh Baguio strawberries"
              className="mt-1.5 w-full rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-3 py-2 text-xs text-[#2A1815] focus:border-[#4B77BE] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={allocating}
            className="w-full rounded-xl bg-[#9E1B24] py-2.5 text-sm font-semibold text-white hover:bg-[#82141C] disabled:opacity-50 transition-colors cursor-pointer"
          >
            {allocating ? 'Allocating Batch...' : `Allocate ${batchTotal} Rolls & Capitalize`}
          </button>
        </form>

        {/* Right 7 cols: Live Dual-Pool Matrix with Instant Safe Rebalancing */}
        <div className="lg:col-span-7 overflow-hidden rounded-xl border border-[#EBDCCB] bg-white">
          <div className="flex items-center justify-between border-b border-[#F3E9DB] px-5 py-3.5">
            <div>
              <h2 className="font-display text-lg font-bold text-[#2A1815]">
                Live SKU Pool Allocation
              </h2>
              <p className="text-xs text-[#765F59]">
                Shift unexpired rolls between pools instantly to release POS combo lockouts.
              </p>
            </div>
            <ArrowLeftRight className="h-4 w-4 text-[#4B77BE]" />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#F3E9DB] bg-[#F9F3E9] text-[#765F59]">
                  <th className="px-4 py-2.5 font-semibold">Crepe Roll Flavor</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Retail</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Walk-In</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Online</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Pool Transfer</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F3E9DB]">
                {singleRolls.map((p) => {
                  const walkIn = effectiveStock.walkIn[p.id] ?? 0;
                  const online = effectiveStock.online[p.id] ?? 0;
                  return (
                    <tr key={p.id} className="hover:bg-[#FFFDF7]">
                      <td className="px-4 py-2.5">
                        <p className="font-semibold text-[#2A1815]">{p.name}</p>
                        <p className="font-mono text-[11px] text-[#765F59]">{p.sku}</p>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-[#2A1815] tabular-nums">
                        {formatCentavos(p.retailPriceCentavos)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums">
                        <span
                          className={
                            walkIn <= 0
                              ? 'text-[#B91C1C]'
                              : walkIn <= 3
                                ? 'text-[#B45309]'
                                : 'text-[#15803D]'
                          }
                        >
                          {walkIn}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold text-[#4B77BE] tabular-nums">
                        {online}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={online <= 0}
                            onClick={() => handleQuickTransfer(p.id, 'online_to_walkin')}
                            className="rounded-md border border-[#EBDCCB] bg-white px-2 py-1 text-[11px] font-semibold text-[#9E1B24] hover:bg-[#F9F3E9] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                            title="Move 1 roll from Online Pre-Order to Walk-In Counter"
                          >
                            +1 Walk-In
                          </button>
                          <button
                            type="button"
                            disabled={walkIn <= 0}
                            onClick={() => handleQuickTransfer(p.id, 'walkin_to_online')}
                            className="rounded-md border border-[#EBDCCB] bg-white px-2 py-1 text-[11px] font-semibold text-[#4B77BE] hover:bg-[#F9F3E9] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                            title="Move 1 roll from Walk-In Counter to Online Pre-Order"
                          >
                            +1 Online
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Custom SKU & Combo Builder Modal */}
      {showSkuModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2A1815]/50 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-[#EBDCCB] bg-[#FFFDF7] p-6 shadow-2xl">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="font-display text-xl font-bold text-[#9E1B24]">
                  Custom Menu SKU &amp; Combo Editor
                </h3>
                <p className="mt-0.5 text-xs text-[#765F59]">
                  Add seasonal Sta. Mesa crepe rolls or composite gift boxes.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowSkuModal(false)}
                className="rounded-lg p-1 text-[#765F59] hover:bg-[#F9F3E9] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveCustomSku} className="mt-4 space-y-4">
              <div className="grid grid-cols-2 gap-2 rounded-lg border border-[#EBDCCB] bg-[#F9F3E9] p-1">
                <button
                  type="button"
                  onClick={() => setSkuCategory('single_roll')}
                  className={`rounded-md py-1.5 text-xs font-semibold cursor-pointer ${
                    skuCategory === 'single_roll' ? 'bg-white text-[#9E1B24] shadow-xs' : 'text-[#765F59]'
                  }`}
                >
                  Single Crepe Roll
                </button>
                <button
                  type="button"
                  onClick={() => setSkuCategory('combo_box')}
                  className={`rounded-md py-1.5 text-xs font-semibold cursor-pointer ${
                    skuCategory === 'combo_box' ? 'bg-white text-[#9E1B24] shadow-xs' : 'text-[#765F59]'
                  }`}
                >
                  Combo Gift Box
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-[#2A1815]">SKU Code</label>
                  <input
                    type="text"
                    required
                    value={skuCode}
                    onChange={(e) => setSkuCode(e.target.value)}
                    placeholder={skuCategory === 'combo_box' ? 'DR-BOX-02' : 'DR-MTC-CRM'}
                    className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 font-mono text-xs uppercase focus:border-[#4B77BE] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#2A1815]">Flavor / Box Name</label>
                  <input
                    type="text"
                    required
                    value={skuName}
                    onChange={(e) => setSkuName(e.target.value)}
                    placeholder={skuCategory === 'combo_box' ? 'Duo Mango & Berry Box' : 'Matcha & Cream'}
                    className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 text-xs focus:border-[#4B77BE] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#2A1815]">Retail Price (₱)</label>
                  <input
                    type="number"
                    step="0.50"
                    min="10"
                    required
                    value={retailPesos}
                    onChange={(e) => setRetailPesos(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 font-mono text-xs focus:border-[#4B77BE] focus:outline-none"
                  />
                </div>
                {skuCategory === 'single_roll' ? (
                  <div>
                    <label className="block text-xs font-semibold text-[#2A1815]">Unit Cost (₱)</label>
                    <input
                      type="number"
                      step="0.50"
                      min="1"
                      required
                      value={costPesos}
                      onChange={(e) => setCostPesos(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 font-mono text-xs focus:border-[#4B77BE] focus:outline-none"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block text-xs font-semibold text-[#2A1815]">Unit Cost</label>
                    <div className="mt-1 rounded-lg border border-[#EBDCCB] bg-[#F9F3E9] px-3 py-2 text-xs text-[#765F59]">
                      Auto-summed
                    </div>
                  </div>
                )}
                <div>
                  <label className="block text-xs font-semibold text-[#2A1815]">Shelf Life (h)</label>
                  <input
                    type="number"
                    min="4"
                    max="72"
                    value={defaultShelf}
                    onChange={(e) => setDefaultShelf(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 font-mono text-xs focus:border-[#4B77BE] focus:outline-none"
                  />
                </div>
              </div>

              {skuCategory === 'single_roll' && (
                <div>
                  <label className="block text-xs font-semibold text-[#2A1815]">Filling Accent Color</label>
                  <div className="mt-1.5 flex items-center gap-2">
                    {['#9E1B24', '#15803D', '#7C3AED', '#F59E0B', '#4B77BE', '#B45309'].map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        onClick={() => setAccentHex(hex)}
                        className={`h-7 w-7 rounded-full border-2 cursor-pointer ${
                          accentHex === hex ? 'border-[#2A1815] scale-110' : 'border-transparent'
                        }`}
                        style={{ backgroundColor: hex }}
                        aria-label={`Select accent color ${hex}`}
                      />
                    ))}
                  </div>
                </div>
              )}

              {skuCategory === 'combo_box' && (
                <div className="space-y-2 rounded-xl border border-[#EBDCCB] bg-white p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#2A1815]">
                      Required Component Rolls (Auto-Lockout Dependencies)
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setComboComponents((prev) => [
                          ...prev,
                          { componentProductId: singleRolls[0]?.id ?? '', requiredQty: 1 },
                        ])
                      }
                      className="text-xs font-semibold text-[#4B77BE] hover:underline cursor-pointer"
                    >
                      + Add component
                    </button>
                  </div>
                  {comboComponents.map((c, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <select
                        value={c.componentProductId}
                        onChange={(e) =>
                          setComboComponents((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, componentProductId: e.target.value } : row
                            )
                          )
                        }
                        className="flex-1 rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-2.5 py-1.5 text-xs"
                      >
                        {singleRolls.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min={1}
                        max={12}
                        value={c.requiredQty}
                        onChange={(e) =>
                          setComboComponents((prev) =>
                            prev.map((row, i) =>
                              i === idx
                                ? { ...row, requiredQty: Math.max(1, Number(e.target.value) || 1) }
                                : row
                            )
                          )
                        }
                        className="w-16 rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-2 py-1.5 text-center font-mono text-xs"
                      />
                      {comboComponents.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setComboComponents((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1 text-[#765F59] hover:text-[#9E1B24] cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowSkuModal(false)}
                  className="rounded-lg border border-[#EBDCCB] bg-white px-4 py-2 text-xs font-semibold text-[#765F59] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingSku}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#9E1B24] px-4 py-2 text-xs font-semibold text-white hover:bg-[#82141C] disabled:opacity-45 cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {savingSku ? 'Saving...' : 'Save to Menu'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Original Dream Rolls Sta. Mesa Menu Poster Reference Modal */}
      {showPosterModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2A1815]/60 p-4">
          <div className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-[#EBDCCB] bg-[#FFFDF7] p-5 shadow-2xl">
            <div className="flex items-center justify-between pb-3">
              <div>
                <h3 className="font-display text-lg font-bold text-[#9E1B24]">
                  dreamrolls — Classic Crepe Rolls Menu Reference
                </h3>
                <p className="text-xs text-[#765F59]">Sta. Mesa storefront pricing guide</p>
              </div>
              <button
                type="button"
                onClick={() => setShowPosterModal(false)}
                className="rounded-lg p-1 text-[#765F59] hover:bg-[#F9F3E9] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <img
              src="/assets/aistudio/Screenshot_2026-11-12_120725_757fe881.png"
              alt="Dream Rolls Classic Crepe Rolls Menu Poster"
              className="w-full rounded-xl border border-[#EBDCCB]"
            />
          </div>
        </div>
      )}
    </div>
  );
};
