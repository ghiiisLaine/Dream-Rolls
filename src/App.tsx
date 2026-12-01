import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpenCheck,
  ChefHat,
  Clock,
  HardDriveDownload,
  Layers,
  Menu,
  PackageCheck,
  RefreshCw,
  ShoppingBag,
  UtensilsCrossed,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { BackupWorkspace } from './components/BackupWorkspace.tsx';
import { BatchWorkspace } from './components/BatchWorkspace.tsx';
import { KitchenBatchModal } from './components/KitchenBatchModal.tsx';
import { LedgerSyncWorkspace } from './components/LedgerSyncWorkspace.tsx';
import { MenuEditorWorkspace } from './components/MenuEditorWorkspace.tsx';
import { PickupWorkspace } from './components/PickupWorkspace.tsx';
import { PosWorkspace } from './components/PosWorkspace.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { ShelfLifeWorkspace } from './components/ShelfLifeWorkspace.tsx';
import { useDreamRollsStore } from './hooks/useDreamRollsStore.ts';
import { APP_VERSION, getShelfLifeStatus, type WorkspaceTab } from './shared/types.ts';

const WORKSPACE_META: Record<
  WorkspaceTab,
  { label: string; section: string; icon: React.ComponentType<{ className?: string }> }
> = {
  pos: { label: 'Counter POS', section: 'Module A · Walk-In Terminal', icon: ShoppingBag },
  pickup: { label: 'Express Pickup', section: 'Module A · Pre-Order Queue', icon: PackageCheck },
  menu_editor: { label: 'Menu Editor', section: 'Catalog · Prices & Items', icon: UtensilsCrossed },
  batches: { label: 'Batch Allocation', section: 'Back-Office · Pools & Stock', icon: Layers },
  shelf_life: { label: 'Stock Shelf Life', section: 'Cold-Chain · FEFO Freshness', icon: Clock },
  ledger: { label: 'Ledger & Sync', section: 'Accounting · Double-Entry', icon: BookOpenCheck },
  backup: { label: 'Backup', section: 'Device Transfer & Excel Graphs', icon: HardDriveDownload },
};

export default function App() {
  const store = useDreamRollsStore();
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('pos');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [kitchenModalOpen, setKitchenModalOpen] = useState(false);
  const isKitchenLead = store.operatorName.toLowerCase().includes('kitchen');

  const pendingPickupsCount = useMemo(
    () => store.snapshot?.preorders.filter((p) => p.status === 'prepaid_pending_pickup').length ?? 0,
    [store.snapshot]
  );

  const expiredBatchesCount = useMemo(() => {
    if (!store.snapshot) return 0;
    return store.snapshot.batches.filter(
      (b) =>
        b.walkInRemaining + b.onlineRemaining > 0 &&
        getShelfLifeStatus(b.expiresAt, store.nowMs).tier === 'expired'
    ).length;
  }, [store.snapshot, store.nowMs]);

  const conflictCount = useMemo(
    () => store.outbox.filter((m) => m.status === 'conflict').length,
    [store.outbox]
  );

  const activeMeta = WORKSPACE_META[activeTab];

  const renderSidebarNav = () => (
    <div className="flex h-full flex-col justify-between bg-[#F9F3E9] border-r border-[#EBDCCB] p-5">
      <div>
        {/* Authentic Dream Rolls Brand Wordmark */}
        <div className="pb-5 border-b border-[#EBDCCB]">
          <button
            type="button"
            onClick={() => {
              setActiveTab('pos');
              setMobileNavOpen(false);
            }}
            className="text-left cursor-pointer"
          >
            <div className="font-display text-2xl font-extrabold tracking-tight text-[#4B77BE] leading-none">
              dreamrolls
            </div>
            <p className="mt-1 font-display text-xs font-bold text-[#9E1B24]">
              classic crepe rolls · sta. mesa
            </p>
          </button>
        </div>

        {/* Workspace Navigation */}
        <nav className="mt-5 space-y-1" aria-label="Primary workspaces">
          {(Object.keys(WORKSPACE_META) as WorkspaceTab[]).map((tabKey) => {
            const meta = WORKSPACE_META[tabKey];
            const Icon = meta.icon;
            const isActive = activeTab === tabKey;

            let counterText: string | null = null;
            if (tabKey === 'pickup' && pendingPickupsCount > 0) {
              counterText = String(pendingPickupsCount);
            } else if (tabKey === 'shelf_life' && expiredBatchesCount > 0) {
              counterText = `${expiredBatchesCount} exp`;
            } else if (tabKey === 'ledger' && (conflictCount > 0 || store.outbox.length > 0)) {
              counterText = conflictCount > 0 ? `${conflictCount} !` : String(store.outbox.length);
            }

            return (
              <button
                key={tabKey}
                type="button"
                onClick={() => {
                  setActiveTab(tabKey);
                  setMobileNavOpen(false);
                }}
                className={`flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  isActive
                    ? 'bg-white text-[#9E1B24] shadow-xs border border-[#EBDCCB]'
                    : 'text-[#2A1815]/80 hover:bg-white/60 hover:text-[#2A1815] border border-transparent'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={`h-4 w-4 ${isActive ? 'text-[#9E1B24]' : 'text-[#4B77BE]'}`}
                  />
                  {meta.label}
                </span>
                {counterText && (
                  <span
                    className={`font-mono text-[11px] font-bold tabular-nums ${
                      tabKey === 'shelf_life' || conflictCount > 0
                        ? 'text-[#B91C1C]'
                        : 'text-[#4B77BE]'
                    }`}
                  >
                    {counterText}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Operator Selector */}
      <div className="space-y-3 border-t border-[#EBDCCB] pt-4">
        <div>
          <label
            htmlFor="operator-select"
            className="block text-[11px] font-semibold text-[#765F59]"
          >
            Active Counter Operator
          </label>
          <select
            id="operator-select"
            value={store.operatorName}
            onChange={(e) => store.setOperatorName(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-2.5 py-1.5 text-xs font-medium text-[#2A1815] focus:border-[#4B77BE] focus:outline-none"
          >
            <option value="Terminal 1 — Sta. Mesa">Terminal 1 — Sta. Mesa</option>
            <option value="Storefront Manager">Storefront Manager</option>
            <option value="Kitchen Lead — Chiller">Kitchen Lead — Chiller</option>
          </select>
        </div>

        <div className="flex items-center justify-between text-[11px] leading-relaxed text-[#765F59]">
          <span>Zero-void double-entry ledger</span>
          <span className="rounded-md border border-[#EBDCCB] bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#4B77BE]">
            {APP_VERSION}
          </span>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen dreamrolls-grid-bg text-[#2A1815] flex">
      {/* Desktop Persistent Sidebar */}
      <aside className="hidden lg:block lg:w-64 lg:shrink-0 lg:sticky lg:top-0 lg:h-screen">
        {renderSidebarNav()}
      </aside>

      {/* Mobile Slide-Over Sidebar */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="w-68 max-w-[82vw] h-full shadow-2xl">{renderSidebarNav()}</div>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="flex-1 bg-[#2A1815]/45"
            aria-label="Close navigation menu"
          />
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Clean Single-Row Top Bar */}
        <header className="sticky top-0 z-30 flex items-center justify-between gap-4 border-b border-[#EBDCCB] bg-[#FFFDF7]/95 px-4 py-3 backdrop-blur-xs sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="rounded-lg border border-[#EBDCCB] bg-white p-2 text-[#2A1815] lg:hidden cursor-pointer"
              aria-label="Open menu"
            >
              <Menu className="h-4 w-4" />
            </button>

            <div className="flex items-center gap-2 text-xs sm:text-sm min-w-0">
              <span className="font-display font-bold text-[#4B77BE] lg:hidden whitespace-nowrap">
                dreamrolls
              </span>
              <span className="text-[#EBDCCB] lg:hidden">/</span>
              <span className="truncate font-semibold text-[#2A1815]">{activeMeta.label}</span>
              <span className="hidden sm:inline text-[#EBDCCB]">/</span>
              <span className="hidden sm:inline truncate text-xs text-[#765F59]">
                {activeMeta.section}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {isKitchenLead && (
              <button
                type="button"
                onClick={() => setKitchenModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#4B77BE] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#3A62A3] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ChefHat className="h-3.5 w-3.5" />
                Add Kitchen Batches
              </button>
            )}

            {/* Interactive Offline Mode Simulator Toggle */}
            <button
              type="button"
              onClick={() => store.setSimulatedOffline((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 sm:px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                store.isOffline
                  ? 'border-[#B45309] bg-[#B45309] text-white'
                  : 'border-[#EBDCCB] bg-white text-[#2A1815] hover:bg-[#F9F3E9]'
              }`}
              title="Toggle offline simulator to test IndexedDB queueing and ACID conflict resolution"
            >
              {store.isOffline ? (
                <>
                  <WifiOff className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Offline Mode</span>
                  <span className="sm:hidden">Offline</span>
                  {store.outbox.length > 0 ? ` (${store.outbox.length})` : ''}
                </>
              ) : (
                <>
                  <Wifi className="h-3.5 w-3.5 text-[#15803D]" />
                  <span className="hidden sm:inline">Simulate Offline</span>
                  <span className="sm:hidden">Online</span>
                </>
              )}
            </button>

            <PWAInstallButton />
          </div>
        </header>

        {/* Contextual Offline / Conflict Banner */}
        {(store.isOffline || conflictCount > 0) && (
          <div
            className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs sm:px-6 ${
              conflictCount > 0
                ? 'border-[#9E1B24]/25 bg-[#9E1B24]/10 text-[#9E1B24]'
                : 'border-[#B45309]/25 bg-[#B45309]/10 text-[#92400E]'
            }`}
          >
            <div className="flex items-center gap-2 font-medium">
              {conflictCount > 0 ? (
                <AlertCircle className="h-4 w-4 shrink-0" />
              ) : (
                <WifiOff className="h-4 w-4 shrink-0" />
              )}
              <span>
                {conflictCount > 0
                  ? `${conflictCount} offline transaction${conflictCount > 1 ? 's' : ''} encountered an ACID stock conflict during sync.`
                  : 'Offline Mode active — Using IndexedDB local cache. Walk-in sales and pickups queue safely for automatic background sync.'}
              </span>
            </div>

            {conflictCount > 0 ? (
              <button
                type="button"
                onClick={() => setActiveTab('ledger')}
                className="font-semibold underline hover:no-underline cursor-pointer"
              >
                Resolve Conflicts
              </button>
            ) : (
              store.simulatedOffline && (
                <button
                  type="button"
                  onClick={() => store.setSimulatedOffline(false)}
                  className="font-semibold underline hover:no-underline cursor-pointer"
                >
                  Reconnect &amp; Sync Now
                </button>
              )
            )}
          </div>
        )}

        {/* Main Viewport */}
        <main className="mx-auto w-full max-w-[1440px] flex-1 p-4 sm:p-6 lg:p-7">
          {store.loading && !store.snapshot ? (
            <div className="space-y-4">
              <div className="h-8 w-64 animate-pulse rounded-lg bg-[#F3E9DB]" />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <div key={n} className="h-64 animate-pulse rounded-xl border border-[#EBDCCB] bg-white" />
                ))}
              </div>
            </div>
          ) : store.error && !store.snapshot ? (
            <div className="mx-auto max-w-md rounded-2xl border border-[#EBDCCB] bg-white p-8 text-center">
              <AlertCircle className="mx-auto h-8 w-8 text-[#9E1B24]" />
              <h2 className="mt-3 font-display text-lg font-bold text-[#2A1815]">
                Storefront Server Unreachable
              </h2>
              <p className="mt-1 text-xs text-[#765F59]">{store.error}</p>
              <button
                type="button"
                onClick={() => void store.fetchSnapshot()}
                className="mt-4 inline-flex items-center gap-2 rounded-xl bg-[#9E1B24] px-4 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Retry Connection
              </button>
            </div>
          ) : store.snapshot ? (
            <>
              {activeTab === 'pos' && (
                <PosWorkspace
                  products={store.snapshot.products}
                  effectiveStock={store.effectiveStock}
                  isOffline={store.isOffline}
                  onSubmitSale={store.submitPosSale}
                />
              )}

              {activeTab === 'menu_editor' && (
                <MenuEditorWorkspace
                  products={store.snapshot.products}
                  onAddProduct={store.addCustomProduct}
                  onUpdateProduct={store.updateMenuItem}
                  onDeleteProduct={store.removeMenuItem}
                />
              )}

              {activeTab === 'pickup' && (
                <PickupWorkspace
                  preorders={store.snapshot.preorders}
                  products={store.snapshot.products}
                  effectiveStock={store.effectiveStock}
                  isOffline={store.isOffline}
                  onCompletePickup={store.completePickup}
                  onCreatePreOrder={store.createPreOrder}
                />
              )}

              {activeTab === 'batches' && (
                <BatchWorkspace
                  products={store.snapshot.products}
                  batches={store.snapshot.batches}
                  effectiveStock={store.effectiveStock}
                  nowMs={store.nowMs}
                  onAllocateBatch={store.allocateBatch}
                  onReallocateBatch={store.reallocateBatch}
                  onAddCustomProduct={store.addCustomProduct}
                  onOpenKitchenModal={() => setKitchenModalOpen(true)}
                />
              )}

              {activeTab === 'shelf_life' && (
                <ShelfLifeWorkspace
                  products={store.snapshot.products}
                  batches={store.snapshot.batches}
                  nowMs={store.nowMs}
                  onDisposeSpoilage={store.disposeSpoilage}
                  onOpenKitchenModal={() => setKitchenModalOpen(true)}
                />
              )}

              {activeTab === 'ledger' && (
                <LedgerSyncWorkspace
                  accounts={store.snapshot.accounts}
                  journals={store.snapshot.journals}
                  trialBalance={store.snapshot.trialBalance}
                  products={store.snapshot.products}
                  outbox={store.outbox}
                  isOffline={store.isOffline}
                  isSyncing={store.isSyncing}
                  onSyncNow={store.syncOutbox}
                  onSimulateDepletion={store.simulateConcurrentDepletion}
                  onResolveByReallocating={store.resolveConflictByReallocatingOnline}
                  onRetryMutation={store.retryOutboxMutation}
                  onDiscardMutation={store.discardOutboxMutation}
                />
              )}

              {activeTab === 'backup' && (
                <BackupWorkspace
                  snapshot={store.snapshot}
                  effectiveStock={store.effectiveStock}
                  outbox={store.outbox}
                  nowMs={store.nowMs}
                  isOffline={store.isOffline}
                  operatorName={store.operatorName}
                  onDownloadJsonBackup={store.downloadJsonBackup}
                  onImportJsonBackup={store.importJsonBackup}
                  onDownloadExcelAnalytics={store.downloadExcelAnalytics}
                />
              )}
            </>
          ) : null}
        </main>
      </div>

      {/* Kitchen Lead Multi-Flavor Production Batch Sheet Modal */}
      {store.snapshot && (
        <KitchenBatchModal
          open={kitchenModalOpen}
          products={store.snapshot.products}
          effectiveStock={store.effectiveStock}
          operatorName={store.operatorName}
          onClose={() => setKitchenModalOpen(false)}
          onSubmitRun={store.allocateKitchenBatchRun}
        />
      )}

      {/* Toast Notifications */}
      {store.toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-50 flex max-w-sm flex-col gap-2">
          {store.toasts.map((t) => (
            <div
              key={t.id}
              className="flex items-start justify-between gap-3 rounded-xl border border-[#EBDCCB] bg-white px-4 py-3 shadow-lg"
            >
              <div className="min-w-0">
                <p
                  className={`text-xs font-bold ${
                    t.kind === 'error'
                      ? 'text-[#B91C1C]'
                      : t.kind === 'warning'
                        ? 'text-[#B45309]'
                        : t.kind === 'success'
                          ? 'text-[#15803D]'
                          : 'text-[#4B77BE]'
                  }`}
                >
                  {t.title}
                </p>
                {t.detail && <p className="mt-0.5 text-[11px] text-[#765F59]">{t.detail}</p>}
              </div>
              <button
                type="button"
                onClick={() => store.dismissToast(t.id)}
                className="rounded p-0.5 text-[#765F59] hover:text-[#2A1815] cursor-pointer"
                aria-label="Dismiss notification"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
