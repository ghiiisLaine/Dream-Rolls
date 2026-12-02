import React, { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  PackageCheck,
  Plus,
  QrCode,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  formatCentavos,
  isValidPhMobile,
  type EffectiveStockMap,
  type PreOrder,
  type PreOrderChannel,
  type PreOrderCreatePayload,
  type Product,
} from '../shared/types.ts';

interface PickupWorkspaceProps {
  preorders: PreOrder[];
  products: Product[];
  effectiveStock: EffectiveStockMap;
  isOffline: boolean;
  onCompletePickup: (preorderId: string, verifiedReference: string) => Promise<boolean>;
  onCreatePreOrder: (
    input: Omit<PreOrderCreatePayload, 'idempotencyKey' | 'operatorName'>
  ) => Promise<{ qrCode: string } | null>;
}

const CHANNEL_LABELS: Record<PreOrderChannel, string> = {
  instagram_dm: 'Instagram DM',
  facebook_dm: 'Facebook DM',
  web_form: 'Web Pre-Order Form',
};

export const PickupWorkspace: React.FC<PickupWorkspaceProps> = ({
  preorders,
  products,
  effectiveStock,
  isOffline,
  onCompletePickup,
  onCreatePreOrder,
}) => {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'pending' | 'completed' | 'all'>('pending');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [verifyRefInput, setVerifyRefInput] = useState('');
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [showIntakeModal, setShowIntakeModal] = useState(false);

  // Pre-Order Intake form state
  const [custName, setCustName] = useState('');
  const [custMobile, setCustMobile] = useState('');
  const [channel, setChannel] = useState<PreOrderChannel>('instagram_dm');
  const [provider, setProvider] = useState<'gcash' | 'maya'>('gcash');
  const [payRef, setPayRef] = useState('');
  const [pickupWindow, setPickupWindow] = useState('3:00 PM – 4:00 PM');
  const [intakeItems, setIntakeItems] = useState<{ productId: string; quantity: number }[]>([
    { productId: products[0]?.id ?? 'prod-mangoes-cream', quantity: 1 },
  ]);
  const [creating, setCreating] = useState(false);
  const confirmPaneRef = useRef<HTMLDivElement | null>(null);

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const pendingOrders = useMemo(
    () => preorders.filter((p) => p.status === 'prepaid_pending_pickup'),
    [preorders]
  );

  const unearnedLiabilityTotal = useMemo(
    () => pendingOrders.reduce((s, p) => s + p.totalCentavos, 0),
    [pendingOrders]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return preorders.filter((p) => {
      if (statusFilter === 'pending' && p.status !== 'prepaid_pending_pickup') return false;
      if (statusFilter === 'completed' && p.status !== 'completed') return false;
      if (!q) return true;
      return (
        p.qrCode.toLowerCase().includes(q) ||
        p.customerMobile.includes(q) ||
        p.customerName.toLowerCase().includes(q) ||
        p.paymentReference.toLowerCase().includes(q)
      );
    });
  }, [preorders, statusFilter, query]);

  const selectedOrder = useMemo(
    () => preorders.find((p) => p.id === selectedId) ?? filtered[0] ?? null,
    [preorders, selectedId, filtered]
  );

  const handleFinalize = async () => {
    if (!selectedOrder || selectedOrder.status !== 'prepaid_pending_pickup') return;
    setProcessingId(selectedOrder.id);
    try {
      const ok = await onCompletePickup(
        selectedOrder.id,
        verifyRefInput.trim() || selectedOrder.paymentReference
      );
      if (ok) {
        setVerifyRefInput('');
      }
    } finally {
      setProcessingId(null);
    }
  };

  const intakeTotalCentavos = useMemo(
    () =>
      intakeItems.reduce(
        (sum, i) => sum + (productMap.get(i.productId)?.retailPriceCentavos ?? 0) * i.quantity,
        0
      ),
    [intakeItems, productMap]
  );

  const handleCreatePreOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanMobile = custMobile.replace(/\D/g, '').slice(0, 11);
    if (!isValidPhMobile(cleanMobile)) return;

    setCreating(true);
    try {
      const created = await onCreatePreOrder({
        customerName: custName.trim(),
        customerMobile: cleanMobile,
        channel,
        paymentProvider: provider,
        paymentReference: payRef.trim(),
        pickupWindow: pickupWindow.trim(),
        items: intakeItems.filter((i) => i.quantity > 0),
      });
      if (created) {
        setShowIntakeModal(false);
        setCustName('');
        setCustMobile('');
        setPayRef('');
        setQuery(created.qrCode);
        setStatusFilter('pending');
      }
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Summary */}
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-semibold tracking-wide text-[#4B77BE]">
            Module A · Express Pickup Queue &amp; Liability Clearing
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#9E1B24]">
            express pickup queue
          </h1>
          <p className="mt-0.5 text-sm text-[#765F59]">
            {pendingOrders.length} pre-paid orders waiting ·{' '}
            <span className="font-mono font-semibold text-[#2A1815] tabular-nums">
              {formatCentavos(unearnedLiabilityTotal)}
            </span>{' '}
            in 2050-Unearned Revenue
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowIntakeModal(true)}
          className="inline-flex items-center gap-2 self-start rounded-xl bg-[#9E1B24] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#82141C] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          Log Pre-Order (IG / FB / Web)
        </button>
      </div>

      {/* Search by 09XX Mobile or Scan QR Bar */}
      <div className="flex flex-col gap-3 rounded-xl border border-[#EBDCCB] bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#4B77BE]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by 09XX mobile number, QR code (DR-2026-0101), or GCash/Maya ref..."
            className="w-full rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] py-2 pl-9 pr-3 text-base sm:text-sm text-[#2A1815] placeholder:text-[#765F59]/70 focus:border-[#4B77BE] focus:outline-none"
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center rounded-lg border border-[#EBDCCB] bg-[#F9F3E9] p-1">
            {(
              [
                ['pending', `Ready (${pendingOrders.length})`],
                ['completed', 'Picked Up'],
                ['all', 'All Orders'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  statusFilter === key
                    ? 'bg-white text-[#9E1B24] shadow-xs'
                    : 'text-[#765F59] hover:text-[#2A1815]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Phone-only pickup symbol button jumping straight to the Confirm Handoff pane below */}
          <button
            type="button"
            onClick={() =>
              confirmPaneRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            }
            className="sm:hidden inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#9E1B24] text-white shadow-xs hover:bg-[#82141C] active:scale-[0.97] transition-all cursor-pointer"
            aria-label="Go to confirm pickup pane"
            title="Go to confirm pickup"
          >
            <PackageCheck className="h-4.5 w-4.5" />
          </button>
        </div>
      </div>

      {/* Split Layout: Queue List (Left 7 cols) + QR & Reference Verification Drawer (Right 5 cols) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <div className="lg:col-span-7 overflow-hidden rounded-xl border border-[#EBDCCB] bg-white">
          {filtered.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm font-semibold text-[#2A1815]">No matching pre-orders found</p>
              <p className="mt-1 text-xs text-[#765F59]">
                Clear your search or log a new pre-paid IG/FB/Web order.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#F3E9DB]">
              {filtered.map((po) => {
                const isSelected = selectedOrder?.id === po.id;
                const isPending = po.status === 'prepaid_pending_pickup';
                return (
                  <button
                    key={po.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(po.id);
                      setVerifyRefInput('');
                    }}
                    className={`flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition-colors cursor-pointer ${
                      isSelected ? 'bg-[#F9F3E9]' : 'hover:bg-[#FFFDF7]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono font-bold text-[#4B77BE]">{po.qrCode}</span>
                        <span className="text-[#765F59]">·</span>
                        <span className="text-[#765F59]">{CHANNEL_LABELS[po.channel]}</span>
                        <span className="text-[#765F59]">·</span>
                        <span
                          className={`font-semibold ${
                            isPending ? 'text-[#B45309]' : 'text-[#15803D]'
                          }`}
                        >
                          {isPending ? 'Pending Pickup' : 'Cleared to Sales'}
                        </span>
                      </div>

                      <p className="mt-1 text-sm font-bold text-[#2A1815]">{po.customerName}</p>
                      <p className="mt-0.5 text-xs text-[#765F59]">
                        <span className="font-mono tabular-nums">{po.customerMobile}</span> ·{' '}
                        {po.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}
                      </p>
                    </div>

                    <div className="text-right shrink-0">
                      <p className="font-mono text-sm font-bold text-[#9E1B24] tabular-nums">
                        {formatCentavos(po.totalCentavos)}
                      </p>
                      <p className="mt-0.5 font-mono text-[11px] text-[#765F59]">
                        {po.paymentProvider.toUpperCase()} · {po.paymentReference}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Verification & Unearned Revenue Clearing Panel */}
        <div
          ref={confirmPaneRef}
          className="lg:col-span-5 rounded-xl border border-[#EBDCCB] bg-white p-5"
        >
          {!selectedOrder ? (
            <div className="py-10 text-center text-sm text-[#765F59]">
              Select a pre-order from the queue to verify QR and release chilled rolls.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-start justify-between border-b border-[#F3E9DB] pb-3.5">
                <div>
                  <div className="flex items-center gap-2 text-xs text-[#4B77BE] font-mono font-bold">
                    <QrCode className="h-4 w-4" />
                    {selectedOrder.qrCode}
                  </div>
                  <h2 className="mt-1 font-display text-xl font-bold text-[#2A1815]">
                    {selectedOrder.customerName}
                  </h2>
                  <p className="font-mono text-xs text-[#765F59] tabular-nums">
                    {selectedOrder.customerMobile} · Pickup {selectedOrder.pickupWindow}
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-mono text-lg font-bold text-[#9E1B24] tabular-nums">
                    {formatCentavos(selectedOrder.totalCentavos)}
                  </p>
                  <p className="text-[11px] text-[#765F59]">
                    {CHANNEL_LABELS[selectedOrder.channel]}
                  </p>
                </div>
              </div>

              {/* Reserved Items */}
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-[#765F59]">
                  Reserved from Online Pre-Order Pool
                </p>
                {selectedOrder.items.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between text-sm text-[#2A1815]"
                  >
                    <span>
                      {item.quantity}× {item.name}
                    </span>
                    <span className="font-mono text-xs tabular-nums">
                      {formatCentavos(item.lineTotalCentavos)}
                    </span>
                  </div>
                ))}
              </div>

              {/* Accounting Treatment Preview */}
              <div className="rounded-xl bg-[#F9F3E9] p-3.5 text-xs space-y-1.5">
                <p className="font-semibold text-[#2A1815]">
                  Automated Double-Entry Clearing Treatment
                </p>
                <div className="flex justify-between font-mono text-[11px] tabular-nums">
                  <span className="text-[#765F59]">DR 2050 Unearned Revenue</span>
                  <span className="font-semibold text-[#2A1815]">
                    {formatCentavos(selectedOrder.totalCentavos)}
                  </span>
                </div>
                <div className="flex justify-between font-mono text-[11px] tabular-nums">
                  <span className="text-[#765F59]">CR 4010 Sales Revenue</span>
                  <span className="font-semibold text-[#15803D]">
                    {formatCentavos(selectedOrder.totalCentavos)}
                  </span>
                </div>
                <div className="flex justify-between font-mono text-[11px] tabular-nums border-t border-[#EBDCCB] pt-1.5">
                  <span className="text-[#765F59]">DR 5010 COGS / CR 1200 Inventory</span>
                  <span className="font-semibold text-[#2A1815]">
                    {formatCentavos(selectedOrder.totalCostCentavos)}
                  </span>
                </div>
              </div>

              {selectedOrder.status === 'prepaid_pending_pickup' ? (
                <div className="space-y-3 pt-1">
                  <div>
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor="verify-ref" className="font-semibold text-[#2A1815]">
                        Verify {selectedOrder.paymentProvider.toUpperCase()} Ref #
                      </label>
                      <button
                        type="button"
                        onClick={() => setVerifyRefInput(selectedOrder.paymentReference)}
                        className="font-mono text-[11px] text-[#4B77BE] hover:underline cursor-pointer"
                      >
                        Match {selectedOrder.paymentReference}
                      </button>
                    </div>
                    <input
                      id="verify-ref"
                      type="text"
                      value={verifyRefInput}
                      onChange={(e) => setVerifyRefInput(e.target.value)}
                      placeholder={`Enter ${selectedOrder.paymentReference} to verify (optional)`}
                      className="mt-1.5 w-full rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-3 py-2 font-mono text-xs text-[#2A1815] focus:border-[#4B77BE] focus:outline-none"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={processingId === selectedOrder.id}
                    onClick={handleFinalize}
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#9E1B24] py-3 text-sm font-semibold text-white hover:bg-[#82141C] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    <PackageCheck className="h-4 w-4" />
                    {processingId === selectedOrder.id
                      ? 'Clearing Liability...'
                      : isOffline
                        ? 'Queue Pickup Clearing Offline'
                        : 'Confirm Handoff & Clear Unearned Revenue'}
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2.5 rounded-xl border border-[#15803D]/25 bg-[#15803D]/8 p-3.5 text-xs text-[#15803D]">
                  <CheckCircle2 className="h-4.5 w-4.5 shrink-0" />
                  <div>
                    <p className="font-semibold">Picked up &amp; Unearned Revenue Cleared</p>
                    <p className="mt-0.5 text-[#2A1815]/80">
                      Completed {selectedOrder.pickedUpAt ? new Date(selectedOrder.pickedUpAt).toLocaleTimeString() : 'just now'}
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Log Pre-Order (IG/FB/Web) Intake Modal */}
      {showIntakeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2A1815]/50 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-[#EBDCCB] bg-[#FFFDF7] p-6 shadow-2xl">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="font-display text-xl font-bold text-[#9E1B24]">
                  Log Pre-Paid Online Order
                </h3>
                <p className="mt-0.5 text-xs text-[#765F59]">
                  Reserves online_preorder_stock &amp; posts DR 1020 Clearing / CR 2050 Unearned Revenue.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowIntakeModal(false)}
                className="rounded-lg p-1 text-[#765F59] hover:bg-[#F9F3E9] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreatePreOrder} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-[#2A1815]">Customer Name</label>
                  <input
                    type="text"
                    required
                    value={custName}
                    onChange={(e) => setCustName(e.target.value)}
                    placeholder="e.g. Andrea Cruz"
                    className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 text-sm focus:border-[#4B77BE] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#2A1815]">11-Digit Mobile</label>
                  <input
                    type="tel"
                    required
                    value={custMobile}
                    onChange={(e) => setCustMobile(e.target.value.replace(/\D/g, '').slice(0, 11))}
                    placeholder="09171234567"
                    className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 font-mono text-sm focus:border-[#4B77BE] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-semibold text-[#2A1815]">Channel</label>
                  <select
                    value={channel}
                    onChange={(e) => setChannel(e.target.value as PreOrderChannel)}
                    className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-2.5 py-2 text-xs focus:border-[#4B77BE] focus:outline-none"
                  >
                    <option value="instagram_dm">Instagram DM</option>
                    <option value="facebook_dm">Facebook DM</option>
                    <option value="web_form">Web Form</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#2A1815]">E-Wallet</label>
                  <select
                    value={provider}
                    onChange={(e) => setProvider(e.target.value as 'gcash' | 'maya')}
                    className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-2.5 py-2 text-xs focus:border-[#4B77BE] focus:outline-none"
                  >
                    <option value="gcash">GCash</option>
                    <option value="maya">Maya</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#2A1815]">Pickup Window</label>
                  <input
                    type="text"
                    required
                    value={pickupWindow}
                    onChange={(e) => setPickupWindow(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-2.5 py-2 text-xs focus:border-[#4B77BE] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#2A1815]">
                  Verified {provider.toUpperCase()} Payment Reference
                </label>
                <input
                  type="text"
                  required
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  placeholder="e.g. GC-8841290042"
                  className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 font-mono text-xs focus:border-[#4B77BE] focus:outline-none"
                />
              </div>

              {/* Items from Online Pool */}
              <div className="space-y-2 rounded-xl border border-[#EBDCCB] bg-white p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#2A1815]">
                    Pre-Order Items (Draws from online_preorder_stock)
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setIntakeItems((prev) => [
                        ...prev,
                        { productId: products[0]?.id ?? 'prod-mangoes-cream', quantity: 1 },
                      ])
                    }
                    className="text-xs font-semibold text-[#4B77BE] hover:underline cursor-pointer"
                  >
                    + Add row
                  </button>
                </div>

                {intakeItems.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <select
                      value={row.productId}
                      onChange={(e) =>
                        setIntakeItems((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, productId: e.target.value } : r))
                        )
                      }
                      className="flex-1 rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-2.5 py-1.5 text-xs"
                    >
                      {products.map((p) => {
                        const onlineLeft = effectiveStock.online[p.id] ?? 0;
                        return (
                          <option key={p.id} value={p.id} disabled={onlineLeft <= 0}>
                            {p.name} — {formatCentavos(p.retailPriceCentavos)} ({onlineLeft} online)
                          </option>
                        );
                      })}
                    </select>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={row.quantity}
                      onChange={(e) =>
                        setIntakeItems((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, quantity: Math.max(1, Number(e.target.value) || 1) } : r
                          )
                        )
                      }
                      className="w-16 rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-2 py-1.5 text-center font-mono text-xs"
                    />
                    {intakeItems.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setIntakeItems((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1 text-[#765F59] hover:text-[#9E1B24] cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}

                <div className="flex items-center justify-between border-t border-[#F3E9DB] pt-2 text-sm font-bold">
                  <span>Pre-Paid Liability Total</span>
                  <span className="font-mono text-[#9E1B24] tabular-nums">
                    {formatCentavos(intakeTotalCentavos)}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowIntakeModal(false)}
                  className="rounded-lg border border-[#EBDCCB] bg-white px-4 py-2 text-xs font-semibold text-[#765F59] hover:bg-[#F9F3E9] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating || !isValidPhMobile(custMobile.replace(/\D/g, ''))}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#9E1B24] px-4 py-2 text-xs font-semibold text-white hover:bg-[#82141C] disabled:opacity-45 cursor-pointer"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {creating ? 'Recording...' : 'Record Payment & Generate QR'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
