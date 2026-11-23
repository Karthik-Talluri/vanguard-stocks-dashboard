"use client";

import React, { useState, useEffect, useRef } from "react";
import {
  PaperAccount,
  PaperTransaction,
  PaperHolding,
  FuturesPosition,
  PendingFuturesOrder,
  FuturesContractSpec,
  fetchPaperAccount,
  fetchPaperTransactions,
  fetchFuturesContracts,
  executePaperOrder,
  executeFuturesOrder,
  closeFuturesPosition,
  cancelFuturesOrder,
  StockOverview,
  TradingUser,
  getActiveTradingUser,
  getLocalPaperAccount,
  getLocalPaperTransactions,
} from "../utils/api";
import TradeModal from "./TradeModal";

interface FuturesDisplayContract {
  ticker: string;
  contract_symbol: string;
  expiry_date: string;
  expiry_formatted: string;
  lot_size: number;
  futures_price: number;
  spot_price: number;
  margin_pct?: number;
}

interface PaperTradingDashboardProps {
  stocks: StockOverview[];
  initialAccount?: PaperAccount | null;
  onAccountUpdated?: (account: PaperAccount) => void;
  onSelectStock?: (ticker: string) => void;
  viewMode?: "trade" | "portfolio";
  onSwitchView?: (view: "trade" | "portfolio") => void;
}

export default function PaperTradingDashboard({
  stocks,
  initialAccount,
  onAccountUpdated,
  onSelectStock,
  viewMode = "portfolio",
  onSwitchView,
}: PaperTradingDashboardProps) {
  const [activeUser, setActiveUser] = useState<TradingUser>(getActiveTradingUser());
  const [account, setAccount] = useState<PaperAccount | null>(
    () => initialAccount || getLocalPaperAccount(getActiveTradingUser().id)
  );
  const [transactions, setTransactions] = useState<PaperTransaction[]>(() =>
    getLocalPaperTransactions(getActiveTradingUser().id)
  );
  const [txFilter, setTxFilter] = useState<"ALL" | "BUY" | "SELL" | "FUTURES">("ALL");
  const [loading, setLoading] = useState<boolean>(!initialAccount && !account);
  const [feedbackBanner, setFeedbackBanner] = useState<{ type: "success" | "error"; message: string } | null>(null);

  // Closing states
  const [closingIds, setClosingIds] = useState<Set<string>>(new Set());
  const [confirmCloseEquityTicker, setConfirmCloseEquityTicker] = useState<string | null>(null);
  const [cancellingIds, setCancellingIds] = useState<Set<string>>(new Set());
  const closingIdsRef = useRef<Set<string>>(new Set());
  const cancellingIdsRef = useRef<Set<string>>(new Set());

  // Trade view toggle (Buy Stock vs Buy Futures)
  const [tradeTab, setTradeTab] = useState<"stock" | "futures">("stock");

  // Available Futures Contracts
  const [futuresContracts, setFuturesContracts] = useState<FuturesContractSpec[]>([]);

  // Stock Order Form State (used inline in Trade view AND in Buy More modal in Portfolio view)
  const [buyStockModalOpen, setBuyStockModalOpen] = useState<boolean>(false);
  const [selectedStock, setSelectedStock] = useState<StockOverview | null>(null);
  const [stockSearch, setStockSearch] = useState<string>("");
  const [stockQuantity, setStockQuantity] = useState<number>(10);
  const [stockConfirming, setStockConfirming] = useState<boolean>(false);
  const [stockSubmitting, setStockSubmitting] = useState<boolean>(false);
  const [stockError, setStockError] = useState<string | null>(null);

  // Futures Order Form State (used inline in Trade view AND in Buy More modal in Portfolio view)
  const [buyFuturesModalOpen, setBuyFuturesModalOpen] = useState<boolean>(false);
  const [selectedFuturesContract, setSelectedFuturesContract] = useState<FuturesDisplayContract | null>(null);
  const [futuresSearch, setFuturesSearch] = useState<string>("");
  const [futuresLots, setFuturesLots] = useState<number>(1);
  const [futuresConfirming, setFuturesConfirming] = useState<boolean>(false);
  const [futuresSubmitting, setFuturesSubmitting] = useState<boolean>(false);
  const [futuresError, setFuturesError] = useState<string | null>(null);

  // Equity Sell Modal (partial sell)
  const [sellModalOpen, setSellModalOpen] = useState<boolean>(false);
  const [sellTicker, setSellTicker] = useState<string>("RELIANCE");

  // Load NSE Futures contracts
  useEffect(() => {
    let cancelled = false;
    fetchFuturesContracts()
      .then((data) => {
        if (!cancelled && data?.contracts?.length > 0) {
          setFuturesContracts(data.contracts);
        }
      })
      .catch((err) => {
        console.warn("Using fallback futures specs from stocks:", err);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Synchronize active trading user switches
  useEffect(() => {
    const handleUserChanged = (e: CustomEvent<TradingUser>) => {
      if (e.detail && e.detail.id !== activeUser.id) {
        setActiveUser(e.detail);
        const cached = getLocalPaperAccount(e.detail.id);
        if (cached) setAccount(cached);
        const cachedTxs = getLocalPaperTransactions(e.detail.id);
        setTransactions(cachedTxs);
        setFeedbackBanner(null);
        setConfirmCloseEquityTicker(null);
      }
    };
    window.addEventListener("paper-user-changed", handleUserChanged as EventListener);
    return () => window.removeEventListener("paper-user-changed", handleUserChanged as EventListener);
  }, [activeUser.id]);

  // Real-time order updates listener
  useEffect(() => {
    const handleAccountUpdated = (e: CustomEvent<{ userId?: string; account?: PaperAccount }>) => {
      if (e.detail?.userId === activeUser.id && e.detail?.account) {
        setAccount(e.detail.account);
        if (onAccountUpdated) onAccountUpdated(e.detail.account);
        const filterType = txFilter === "ALL" ? undefined : txFilter;
        fetchPaperTransactions(activeUser.id, filterType).then(setTransactions);
      }
    };
    window.addEventListener("paper-account-updated", handleAccountUpdated as EventListener);
    return () => window.removeEventListener("paper-account-updated", handleAccountUpdated as EventListener);
  }, [activeUser.id, txFilter, onAccountUpdated]);

  const loadData = async (isManualRefresh = false) => {
    try {
      if (isManualRefresh || !account) {
        setLoading(true);
      }
      const acc = await fetchPaperAccount(activeUser.id);
      setAccount(acc);
      if (onAccountUpdated) onAccountUpdated(acc);

      const filterType = txFilter === "ALL" ? undefined : txFilter;
      const txs = await fetchPaperTransactions(activeUser.id, filterType);
      setTransactions(txs);
    } catch (err) {
      console.error("Error loading paper trading data:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    const interval = setInterval(() => loadData(false), 15000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeUser.id, txFilter]);

  const broadcastAccountUpdate = (updatedAccount: PaperAccount, order?: unknown) => {
    setAccount(updatedAccount);
    if (onAccountUpdated) onAccountUpdated(updatedAccount);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("paper-account-updated", {
          detail: { userId: activeUser.id, account: updatedAccount, order },
        })
      );
    }
    const filterType = txFilter === "ALL" ? undefined : txFilter;
    fetchPaperTransactions(activeUser.id, filterType).then(setTransactions);
  };

  // Close Full Equity Position (sells 100% of shares)
  const handleCloseEquityPosition = async (holding: PaperHolding) => {
    const key = `EQ-${holding.ticker}`;
    if (closingIdsRef.current.has(key)) return;
    closingIdsRef.current.add(key);
    setClosingIds(new Set(closingIdsRef.current));
    setFeedbackBanner(null);

    try {
      const idemKey = `EQCLOSE-${holding.ticker}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const res = await executePaperOrder(activeUser.id, holding.ticker, "SELL", holding.quantity, idemKey);
      broadcastAccountUpdate(res.account, res.order);
      setConfirmCloseEquityTicker(null);
      setFeedbackBanner({
        type: "success",
        message: `Closed ${holding.ticker} (${holding.quantity} shares sold).`,
      });
    } catch (err: unknown) {
      setFeedbackBanner({
        type: "error",
        message: err instanceof Error ? err.message : `Failed to close ${holding.ticker}`,
      });
    } finally {
      closingIdsRef.current.delete(key);
      setClosingIds(new Set(closingIdsRef.current));
    }
  };

  // Close Futures Position
  const handleCloseFutures = async (pos: FuturesPosition) => {
    if (closingIdsRef.current.has(pos.id)) return;
    closingIdsRef.current.add(pos.id);
    setClosingIds(new Set(closingIdsRef.current));
    setFeedbackBanner(null);

    try {
      const idemKey = `FUTCLOSE-${pos.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const res = await closeFuturesPosition(activeUser.id, pos.id, idemKey);
      broadcastAccountUpdate(res.account, res.order);
      setFeedbackBanner({
        type: "success",
        message: res.order?.message || `Closed ${pos.contract_symbol}.`,
      });
    } catch (err: unknown) {
      setFeedbackBanner({
        type: "error",
        message: err instanceof Error ? err.message : `Failed to close ${pos.contract_symbol}`,
      });
    } finally {
      closingIdsRef.current.delete(pos.id);
      setClosingIds(new Set(closingIdsRef.current));
    }
  };

  // Cancel Pending Futures Order
  const handleCancelPendingFutures = async (ord: PendingFuturesOrder) => {
    if (cancellingIdsRef.current.has(ord.id)) return;
    cancellingIdsRef.current.add(ord.id);
    setCancellingIds(new Set(cancellingIdsRef.current));
    setFeedbackBanner(null);

    try {
      const res = await cancelFuturesOrder(activeUser.id, ord.id);
      broadcastAccountUpdate(res.account);
      setFeedbackBanner({
        type: "success",
        message: res.cancel?.message || `Cancelled order for ${ord.contract_symbol}.`,
      });
    } catch (err: unknown) {
      setFeedbackBanner({
        type: "error",
        message: err instanceof Error ? err.message : `Failed to cancel order for ${ord.contract_symbol}`,
      });
    } finally {
      cancellingIdsRef.current.delete(ord.id);
      setCancellingIds(new Set(cancellingIdsRef.current));
    }
  };

  // Execute Buy Stock
  const handleExecuteBuyStock = async () => {
    if (!selectedStock || stockSubmitting) return;
    const cash = account?.available_cash ?? 10000000;
    const totalVal = stockQuantity * selectedStock.price;

    if (stockQuantity <= 0) {
      setStockError("Enter a valid quantity of at least 1 share.");
      return;
    }
    if (totalVal > cash) {
      setStockError(
        `Insufficient cash. Required ₹${totalVal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}, Available ₹${cash.toLocaleString("en-IN", { minimumFractionDigits: 2 })}.`
      );
      return;
    }

    setStockSubmitting(true);
    setStockError(null);
    try {
      const idemKey = `EQBUY-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const res = await executePaperOrder(activeUser.id, selectedStock.ticker, "BUY", stockQuantity, idemKey);
      broadcastAccountUpdate(res.account, res.order);
      setFeedbackBanner({
        type: "success",
        message: `Bought ${stockQuantity} shares of ${selectedStock.ticker} at ₹${selectedStock.price.toFixed(2)}.`,
      });
      setBuyStockModalOpen(false);
      setStockConfirming(false);
      setStockQuantity(10);
    } catch (err: unknown) {
      setStockError(err instanceof Error ? err.message : "Failed to execute stock buy");
    } finally {
      setStockSubmitting(false);
    }
  };

  // Execute Buy Futures
  const handleExecuteBuyFutures = async () => {
    if (!selectedFuturesContract || futuresSubmitting) return;
    const cash = account?.available_cash ?? 10000000;
    const price = selectedFuturesContract.futures_price || selectedFuturesContract.spot_price;
    const lotSize = selectedFuturesContract.lot_size || 1;
    const totalQty = futuresLots * lotSize;
    const marginReq = Math.round(totalQty * price * (selectedFuturesContract.margin_pct || 0.05));

    if (futuresLots <= 0) {
      setFuturesError("Enter at least 1 lot.");
      return;
    }
    if (marginReq > cash) {
      setFuturesError(
        `Insufficient cash for margin. Required ₹${marginReq.toLocaleString("en-IN")}, Available ₹${cash.toLocaleString("en-IN")}.`
      );
      return;
    }

    setFuturesSubmitting(true);
    setFuturesError(null);
    try {
      const idemKey = `FUTBUY-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const res = await executeFuturesOrder(
        activeUser.id,
        selectedFuturesContract.ticker,
        "BUY",
        futuresLots,
        "MARKET",
        undefined,
        selectedFuturesContract.expiry_date,
        idemKey
      );
      broadcastAccountUpdate(res.account, res.order);
      setFeedbackBanner({
        type: "success",
        message: `Bought ${futuresLots} lot${futuresLots === 1 ? "" : "s"} (${totalQty} qty) of ${selectedFuturesContract.contract_symbol}.`,
      });
      setBuyFuturesModalOpen(false);
      setFuturesConfirming(false);
      setFuturesLots(1);
    } catch (err: unknown) {
      setFuturesError(err instanceof Error ? err.message : "Failed to execute futures buy");
    } finally {
      setFuturesSubmitting(false);
    }
  };

  // Fallback futures contracts if API is loading
  const displayFuturesContracts: FuturesDisplayContract[] =
    futuresContracts.length > 0
      ? futuresContracts
      : stocks.map((s) => ({
          ticker: s.ticker,
          contract_symbol: `${s.ticker} FUT`,
          expiry_date: "2026-11-26",
          expiry_formatted: "26 Nov 2026",
          lot_size: 500,
          spot_price: s.price,
          futures_price: Math.round(s.price * 1.004 * 100) / 100,
          margin_pct: 0.05,
        }));

  const openBuyStockModalForTicker = (ticker?: string) => {
    const found = ticker ? stocks.find((s) => s.ticker === ticker) || null : null;
    setSelectedStock(found);
    setStockSearch(ticker || "");
    setStockQuantity(10);
    setStockConfirming(false);
    setStockError(null);
    setBuyStockModalOpen(true);
  };

  const openBuyFuturesModalForTicker = (ticker?: string) => {
    const found = ticker ? displayFuturesContracts.find((c) => c.ticker === ticker) || null : null;
    setSelectedFuturesContract(found);
    setFuturesSearch(ticker || "");
    setFuturesLots(1);
    setFuturesConfirming(false);
    setFuturesError(null);
    setBuyFuturesModalOpen(true);
  };

  const filteredStocksList = stocks.filter((s) => {
    if (!stockSearch) return true;
    const q = stockSearch.trim().toUpperCase();
    return s.ticker.toUpperCase().includes(q) || (s.sector && s.sector.toUpperCase().includes(q));
  });

  const filteredContractsList = displayFuturesContracts.filter((c) => {
    if (!futuresSearch) return true;
    const q = futuresSearch.trim().toUpperCase();
    return c.ticker.toUpperCase().includes(q) || c.contract_symbol.toUpperCase().includes(q);
  });

  if (loading && !account) {
    return (
      <div className="glass-panel" style={{ padding: "36px", textAlign: "center", color: "var(--color-text-secondary)" }}>
        Loading paper trading account...
      </div>
    );
  }

  const futuresPositions = account?.futures_positions || [];
  const equityHoldings = account?.holdings || [];
  const totalPositionsCount = futuresPositions.length + equityHoldings.length;
  const availableCash = account?.available_cash ?? 10000000;
  const totalUnrealizedPnl = account?.unrealized_pnl ?? 0;
  const isProfit = totalUnrealizedPnl >= 0;

  // Active selling equity holding for TradeModal (partial Sell)
  const activeSellHolding = account?.holdings.find((h) => h.ticker === sellTicker);
  const activeSellStock = stocks.find((s) => s.ticker === sellTicker);
  const activeSellPrice = activeSellStock?.price || activeSellHolding?.current_price || 1000.0;
  const activeSellQty = activeSellHolding?.quantity || 0;

  // Reusable Stock Order Form Body (used inline in Trade tab & in Buy More modal)
  const renderStockOrderForm = (isModal: boolean) => {
    const liveStock = selectedStock ? stocks.find((s) => s.ticker === selectedStock.ticker) || selectedStock : null;
    const price = liveStock?.price || 0;
    const orderTotal = stockQuantity * price;
    const maxAffordable = price > 0 ? Math.floor(availableCash / price) : 0;
    const canAfford = orderTotal <= availableCash && stockQuantity > 0;

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
        {!liveStock ? (
          <>
            <input
              type="text"
              placeholder="Search NSE stock (e.g. RELIANCE, TCS, HDFCBANK)..."
              value={stockSearch}
              onChange={(e) => setStockSearch(e.target.value)}
              style={{
                width: "100%",
                padding: "10px 12px",
                borderRadius: "8px",
                background: "var(--bg-main)",
                border: "1px solid var(--border-subtle)",
                color: "var(--color-text-primary)",
                fontSize: "13px",
              }}
            />

            <div
              style={{
                display: "flex",
                flexDirection: "column",
                maxHeight: isModal ? "320px" : "340px",
                overflowY: "auto",
                border: "1px solid var(--border-subtle)",
                borderRadius: "8px",
              }}
            >
              {filteredStocksList.map((s) => (
                <button
                  key={s.ticker}
                  type="button"
                  onClick={() => {
                    setSelectedStock(s);
                    setStockQuantity(10);
                    setStockConfirming(false);
                    setStockError(null);
                  }}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "10px 12px",
                    background: "var(--bg-card)",
                    border: "none",
                    borderBottom: "1px solid var(--border-subtle)",
                    borderRadius: 0,
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  <div>
                    <div style={{ fontSize: "13.5px", fontWeight: "700", color: "var(--color-text-primary)" }}>
                      {s.ticker}
                    </div>
                    <div style={{ fontSize: "11px", color: "var(--color-text-muted)" }}>{s.sector}</div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div style={{ fontSize: "13.5px", fontWeight: "700", color: "var(--color-text-primary)", fontVariantNumeric: "tabular-nums" }}>
                      ₹{s.price.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </div>
                    <div
                      style={{
                        fontSize: "11px",
                        fontWeight: "600",
                        color: s.change_pct >= 0 ? "var(--color-buy)" : "var(--color-sell)",
                      }}
                    >
                      {s.change_pct >= 0 ? "+" : ""}
                      {s.change_pct.toFixed(2)}%
                    </div>
                  </div>
                </button>
              ))}
              {filteredStocksList.length === 0 && (
                <div style={{ padding: "20px", textAlign: "center", fontSize: "12px", color: "var(--color-text-muted)" }}>
                  No stocks matching &ldquo;{stockSearch}&rdquo;
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            {/* Selected Stock Summary */}
            <div
              style={{
                padding: "12px",
                borderRadius: "8px",
                background: "var(--bg-main)",
                border: "1px solid var(--border-subtle)",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "8px",
              }}
            >
              <div>
                <div style={{ fontSize: "15px", fontWeight: "800", color: "var(--color-text-primary)" }}>
                  {liveStock.ticker}
                </div>
                <div style={{ fontSize: "12px", color: "var(--color-text-secondary)" }}>
                  Live Price: <strong>₹{price.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedStock(null);
                  setStockConfirming(false);
                  setStockError(null);
                }}
                style={{
                  padding: "5px 10px",
                  borderRadius: "6px",
                  background: "var(--bg-card)",
                  border: "1px solid var(--border-subtle)",
                  fontSize: "11px",
                  fontWeight: "700",
                  color: "var(--color-text-secondary)",
                }}
              >
                Change Stock
              </button>
            </div>

            {/* Quantity Input */}
            <div>
              <label style={{ display: "block", fontSize: "12px", fontWeight: "700", color: "var(--color-text-secondary)", marginBottom: "6px" }}>
                Quantity (Shares)
              </label>
              <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                <button
                  type="button"
                  onClick={() => {
                    setStockQuantity(Math.max(1, stockQuantity - 1));
                    setStockConfirming(false);
                  }}
                  style={{ width: "40px", height: "40px", fontSize: "18px", fontWeight: "700" }}
                >
                  −
                </button>
                <input
                  type="number"
                  min={1}
                  value={stockQuantity}
                  onChange={(e) => {
                    setStockQuantity(Math.max(1, parseInt(e.target.value, 10) || 1));
                    setStockConfirming(false);
                  }}
                  style={{
                    flex: 1,
                    height: "40px",
                    textAlign: "center",
                    fontSize: "15px",
                    fontWeight: "800",
                    background: "var(--bg-card)",
                  }}
                />
                <button
                  type="button"
                  onClick={() => {
                    setStockQuantity(stockQuantity + 1);
                    setStockConfirming(false);
                  }}
                  style={{ width: "40px", height: "40px", fontSize: "18px", fontWeight: "700" }}
                >
                  +
                </button>
              </div>
              <div style={{ display: "flex", gap: "6px", marginTop: "8px", flexWrap: "wrap" }}>
                {[5, 10, 25, 50].map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => {
                      setStockQuantity(q);
                      setStockConfirming(false);
                    }}
                    style={{
                      padding: "4px 10px",
                      fontSize: "11px",
                      fontWeight: "700",
                      background: stockQuantity === q ? "var(--accent-ml)" : "var(--bg-main)",
                      color: stockQuantity === q ? "#ffffff" : "var(--color-text-secondary)",
                      borderColor: stockQuantity === q ? "var(--accent-ml)" : "var(--border-subtle)",
                    }}
                  >
                    {q}
                  </button>
                ))}
                {maxAffordable > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setStockQuantity(maxAffordable);
                      setStockConfirming(false);
                    }}
                    style={{
                      padding: "4px 10px",
                      fontSize: "11px",
                      fontWeight: "700",
                      background: "var(--bg-main)",
                      color: "var(--color-buy)",
                    }}
                  >
                    Max ({maxAffordable})
                  </button>
                )}
              </div>
            </div>

            {/* Order Summary */}
            <div
              style={{
                padding: "10px 12px",
                borderRadius: "8px",
                background: "var(--bg-main)",
                border: "1px solid var(--border-subtle)",
                display: "flex",
                flexDirection: "column",
                gap: "6px",
                fontSize: "12.5px",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "var(--color-text-secondary)" }}>Order Total</span>
                <strong style={{ color: "var(--color-text-primary)", fontVariantNumeric: "tabular-nums" }}>
                  ₹{orderTotal.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "var(--color-text-secondary)" }}>Available Cash</span>
                <strong style={{ color: canAfford ? "var(--color-buy)" : "var(--color-sell)", fontVariantNumeric: "tabular-nums" }}>
                  ₹{availableCash.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </strong>
              </div>
            </div>

            {stockError && (
              <div style={{ padding: "8px 10px", borderRadius: "6px", background: "rgba(220, 38, 38, 0.08)", color: "var(--color-sell)", fontSize: "12px", fontWeight: "600" }}>
                {stockError}
              </div>
            )}

            {/* Confirmation Step */}
            {stockConfirming ? (
              <div
                style={{
                  padding: "12px",
                  borderRadius: "8px",
                  background: "rgba(5, 150, 105, 0.08)",
                  border: "1px solid var(--color-buy)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                <div style={{ fontSize: "12.5px", fontWeight: "700", color: "var(--color-text-primary)" }}>
                  Confirm buying {stockQuantity} shares of {liveStock.ticker} for ₹{orderTotal.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}?
                </div>
                <div style={{ display: "flex", gap: "8px" }}>
                  <button
                    type="button"
                    disabled={stockSubmitting}
                    onClick={() => setStockConfirming(false)}
                    style={{ flex: 1, padding: "9px", fontSize: "12.5px", fontWeight: "700", background: "var(--bg-card)" }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={stockSubmitting}
                    onClick={handleExecuteBuyStock}
                    style={{
                      flex: 2,
                      padding: "9px",
                      fontSize: "13px",
                      fontWeight: "800",
                      background: "var(--color-buy)",
                      color: "#ffffff",
                      border: "none",
                    }}
                  >
                    {stockSubmitting ? "Placing Order..." : "Confirm Buy Stock"}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                disabled={!canAfford || stockSubmitting}
                onClick={() => setStockConfirming(true)}
                style={{
                  width: "100%",
                  padding: "12px",
                  borderRadius: "8px",
                  background: canAfford ? "var(--color-buy)" : "var(--border-subtle)",
                  color: canAfford ? "#ffffff" : "var(--color-text-muted)",
                  border: "none",
                  fontSize: "14px",
                  fontWeight: "800",
                  cursor: canAfford ? "pointer" : "not-allowed",
                }}
              >
                Buy {stockQuantity} {liveStock.ticker}
              </button>
            )}
          </>
        )}
      </div>
    );
  };

  // Reusable Futures Order Form Body (used inline in Trade tab & in Buy More modal)
  const renderFuturesOrderForm = (isModal: boolean) => {
    const contract = selectedFuturesContract;
    const price = contract ? contract.futures_price || contract.spot_price : 0;
    const lotSize = contract?.lot_size || 1;
    const totalQty = futuresLots * lotSize;
    const marginPct = contract?.margin_pct || 0.05;
    const marginReq = Math.round(totalQty * price * marginPct);
    const marginPerLot = Math.round(lotSize * price * marginPct);
    const maxLots = marginPerLot > 0 ? Math.floor(availableCash / marginPerLot) : 0;
    const canAfford = marginReq <= availableCash && futuresLots > 0;

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
        {!contract ? (
          <>
            <input
              type="text"
              placeholder="Search NSE futures contract (e.g. RELIANCE, HINDALCO)..."
              value={futuresSearch}
              onChange={(e) => setFuturesSearch(e.target.value)}
              style={{
                width: "100%",
                padding: "10px 12px",
                borderRadius: "8px",
                background: "var(--bg-main)",
                border: "1px solid var(--border-subtle)",
                color: "var(--color-text-primary)",
                fontSize: "13px",
              }}
            />

            <div
              style={{
                display: "flex",
                flexDirection: "column",
                maxHeight: isModal ? "320px" : "340px",
                overflowY: "auto",
                border: "1px solid var(--border-subtle)",
                borderRadius: "8px",
              }}
            >
              {filteredContractsList.map((c) => (
                <button
                  key={c.contract_symbol}
                  type="button"
                  onClick={() => {
                    setSelectedFuturesContract(c);
                    setFuturesLots(1);
                    setFuturesConfirming(false);
                    setFuturesError(null);
                  }}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "10px 12px",
                    background: "var(--bg-card)",
                    border: "none",
                    borderBottom: "1px solid var(--border-subtle)",
                    borderRadius: 0,
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  <div>
                    <div style={{ fontSize: "13.5px", fontWeight: "700", color: "var(--color-text-primary)" }}>
                      {c.contract_symbol}
                    </div>
                    <div style={{ fontSize: "11px", color: "var(--color-text-muted)" }}>
                      Exp: {c.expiry_formatted} • Lot: {c.lot_size.toLocaleString("en-IN")}
                    </div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div style={{ fontSize: "13.5px", fontWeight: "700", color: "var(--accent-ml)", fontVariantNumeric: "tabular-nums" }}>
                      ₹{(c.futures_price || c.spot_price).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </div>
                    <div style={{ fontSize: "10.5px", color: "var(--color-text-muted)" }}>Futures</div>
                  </div>
                </button>
              ))}
              {filteredContractsList.length === 0 && (
                <div style={{ padding: "20px", textAlign: "center", fontSize: "12px", color: "var(--color-text-muted)" }}>
                  No futures contracts matching &ldquo;{futuresSearch}&rdquo;
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            {/* Contract Details: Symbol, Expiry, Lot Size, Price */}
            <div
              style={{
                padding: "12px",
                borderRadius: "8px",
                background: "var(--bg-main)",
                border: "1px solid var(--border-subtle)",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                gap: "8px",
              }}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                <div style={{ fontSize: "15px", fontWeight: "800", color: "var(--color-text-primary)" }}>
                  {contract.contract_symbol}
                </div>
                <div style={{ fontSize: "12px", color: "var(--color-text-secondary)" }}>
                  Expiry: <strong>{contract.expiry_formatted}</strong> • Lot Size: <strong>{lotSize.toLocaleString("en-IN")}</strong>
                </div>
                <div style={{ fontSize: "12px", color: "var(--color-text-secondary)" }}>
                  Futures Price: <strong style={{ color: "var(--accent-ml)" }}>₹{price.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedFuturesContract(null);
                  setFuturesConfirming(false);
                  setFuturesError(null);
                }}
                style={{
                  padding: "5px 10px",
                  borderRadius: "6px",
                  background: "var(--bg-card)",
                  border: "1px solid var(--border-subtle)",
                  fontSize: "11px",
                  fontWeight: "700",
                  color: "var(--color-text-secondary)",
                  flexShrink: 0,
                }}
              >
                Change
              </button>
            </div>

            {/* Number of Lots Input */}
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                <label style={{ fontSize: "12px", fontWeight: "700", color: "var(--color-text-secondary)" }}>
                  Number of Lots
                </label>
                <span style={{ fontSize: "11.5px", color: "var(--color-text-muted)", fontWeight: "600" }}>
                  Total Qty: {totalQty.toLocaleString("en-IN")} shares
                </span>
              </div>
              <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                <button
                  type="button"
                  onClick={() => {
                    setFuturesLots(Math.max(1, futuresLots - 1));
                    setFuturesConfirming(false);
                  }}
                  style={{ width: "40px", height: "40px", fontSize: "18px", fontWeight: "700" }}
                >
                  −
                </button>
                <input
                  type="number"
                  min={1}
                  value={futuresLots}
                  onChange={(e) => {
                    setFuturesLots(Math.max(1, parseInt(e.target.value, 10) || 1));
                    setFuturesConfirming(false);
                  }}
                  style={{
                    flex: 1,
                    height: "40px",
                    textAlign: "center",
                    fontSize: "15px",
                    fontWeight: "800",
                    background: "var(--bg-card)",
                  }}
                />
                <button
                  type="button"
                  onClick={() => {
                    setFuturesLots(futuresLots + 1);
                    setFuturesConfirming(false);
                  }}
                  style={{ width: "40px", height: "40px", fontSize: "18px", fontWeight: "700" }}
                >
                  +
                </button>
              </div>
              <div style={{ display: "flex", gap: "6px", marginTop: "8px", flexWrap: "wrap" }}>
                {[1, 2, 5, 10].map((l) => (
                  <button
                    key={l}
                    type="button"
                    onClick={() => {
                      setFuturesLots(l);
                      setFuturesConfirming(false);
                    }}
                    style={{
                      padding: "4px 10px",
                      fontSize: "11px",
                      fontWeight: "700",
                      background: futuresLots === l ? "var(--accent-ml)" : "var(--bg-main)",
                      color: futuresLots === l ? "#ffffff" : "var(--color-text-secondary)",
                      borderColor: futuresLots === l ? "var(--accent-ml)" : "var(--border-subtle)",
                    }}
                  >
                    {l} {l === 1 ? "Lot" : "Lots"}
                  </button>
                ))}
                {maxLots > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setFuturesLots(maxLots);
                      setFuturesConfirming(false);
                    }}
                    style={{
                      padding: "4px 10px",
                      fontSize: "11px",
                      fontWeight: "700",
                      background: "var(--bg-main)",
                      color: "var(--accent-ml)",
                    }}
                  >
                    Max ({maxLots})
                  </button>
                )}
              </div>
            </div>

            {/* Margin & Cash Summary */}
            <div
              style={{
                padding: "10px 12px",
                borderRadius: "8px",
                background: "var(--bg-main)",
                border: "1px solid var(--border-subtle)",
                display: "flex",
                flexDirection: "column",
                gap: "6px",
                fontSize: "12.5px",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "var(--color-text-secondary)" }}>Required Margin ({Math.round(marginPct * 100)}%)</span>
                <strong style={{ color: "var(--color-text-primary)", fontVariantNumeric: "tabular-nums" }}>
                  ₹{marginReq.toLocaleString("en-IN")}
                </strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "var(--color-text-secondary)" }}>Available Cash</span>
                <strong style={{ color: canAfford ? "var(--color-buy)" : "var(--color-sell)", fontVariantNumeric: "tabular-nums" }}>
                  ₹{availableCash.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </strong>
              </div>
            </div>

            {futuresError && (
              <div style={{ padding: "8px 10px", borderRadius: "6px", background: "rgba(220, 38, 38, 0.08)", color: "var(--color-sell)", fontSize: "12px", fontWeight: "600" }}>
                {futuresError}
              </div>
            )}

            {/* Confirmation Step */}
            {futuresConfirming ? (
              <div
                style={{
                  padding: "12px",
                  borderRadius: "8px",
                  background: "rgba(79, 70, 229, 0.08)",
                  border: "1px solid var(--accent-ml)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                <div style={{ fontSize: "12.5px", fontWeight: "700", color: "var(--color-text-primary)" }}>
                  Confirm buying {futuresLots} lot{futuresLots === 1 ? "" : "s"} ({totalQty.toLocaleString("en-IN")} qty) of {contract.contract_symbol}? Margin: ₹{marginReq.toLocaleString("en-IN")}.
                </div>
                <div style={{ display: "flex", gap: "8px" }}>
                  <button
                    type="button"
                    disabled={futuresSubmitting}
                    onClick={() => setFuturesConfirming(false)}
                    style={{ flex: 1, padding: "9px", fontSize: "12.5px", fontWeight: "700", background: "var(--bg-card)" }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={futuresSubmitting}
                    onClick={handleExecuteBuyFutures}
                    style={{
                      flex: 2,
                      padding: "9px",
                      fontSize: "13px",
                      fontWeight: "800",
                      background: "var(--accent-ml)",
                      color: "#ffffff",
                      border: "none",
                    }}
                  >
                    {futuresSubmitting ? "Placing Order..." : "Confirm Buy Futures"}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                disabled={!canAfford || futuresSubmitting}
                onClick={() => setFuturesConfirming(true)}
                style={{
                  width: "100%",
                  padding: "12px",
                  borderRadius: "8px",
                  background: canAfford ? "var(--accent-ml)" : "var(--border-subtle)",
                  color: canAfford ? "#ffffff" : "var(--color-text-muted)",
                  border: "none",
                  fontSize: "14px",
                  fontWeight: "800",
                  cursor: canAfford ? "pointer" : "not-allowed",
                }}
              >
                Buy {futuresLots} {futuresLots === 1 ? "Lot" : "Lots"} ({contract.ticker} FUT)
              </button>
            )}
          </>
        )}
      </div>
    );
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px", width: "100%" }} className="animate-fade-in">
      {/* Feedback Banner */}
      {feedbackBanner && (
        <div
          style={{
            padding: "10px 14px",
            borderRadius: "8px",
            fontSize: "12.5px",
            fontWeight: "600",
            background: feedbackBanner.type === "success" ? "rgba(5, 150, 105, 0.1)" : "rgba(220, 38, 38, 0.1)",
            border: `1px solid ${feedbackBanner.type === "success" ? "var(--color-buy)" : "var(--color-sell)"}`,
            color: feedbackBanner.type === "success" ? "var(--color-buy)" : "var(--color-sell)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "8px",
          }}
        >
          <span>{feedbackBanner.message}</span>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            {viewMode === "trade" && feedbackBanner.type === "success" && onSwitchView && (
              <button
                type="button"
                onClick={() => onSwitchView("portfolio")}
                style={{
                  padding: "4px 10px",
                  borderRadius: "6px",
                  background: "var(--color-buy)",
                  color: "#ffffff",
                  border: "none",
                  fontSize: "11px",
                  fontWeight: "700",
                }}
              >
                View Positions →
              </button>
            )}
            <button
              type="button"
              onClick={() => setFeedbackBanner(null)}
              style={{ background: "transparent", border: "none", color: "inherit", fontSize: "13px", padding: "2px 4px" }}
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* ============================================================= */}
      {/* MODE A: TRADE VIEW (Buy Stock & Buy Futures Simple Order Form)*/}
      {/* ============================================================= */}
      {viewMode === "trade" && (
        <div
          className="glass-panel"
          style={{
            padding: "clamp(14px, 3vw, 20px)",
            maxWidth: "680px",
            margin: "0 auto",
            width: "100%",
            display: "flex",
            flexDirection: "column",
            gap: "14px",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
            <h2 style={{ fontSize: "16px", fontWeight: "800", margin: 0, color: "var(--color-text-primary)" }}>
              Paper Trading
            </h2>
            <span style={{ fontSize: "12px", color: "var(--color-text-secondary)" }}>
              Available Cash: <strong style={{ color: "var(--color-text-primary)" }}>₹{availableCash.toLocaleString("en-IN", { maximumFractionDigits: 0 })}</strong>
            </span>
          </div>

          {/* Two Clear Actions: Buy Stock | Buy Futures */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
            <button
              type="button"
              onClick={() => {
                setTradeTab("stock");
                setStockConfirming(false);
                setStockError(null);
              }}
              style={{
                padding: "11px 14px",
                borderRadius: "8px",
                background: tradeTab === "stock" ? "var(--color-buy)" : "var(--bg-main)",
                color: tradeTab === "stock" ? "#ffffff" : "var(--color-text-secondary)",
                border: `1px solid ${tradeTab === "stock" ? "var(--color-buy)" : "var(--border-subtle)"}`,
                fontSize: "13.5px",
                fontWeight: "800",
                cursor: "pointer",
              }}
            >
              Buy Stock
            </button>

            <button
              type="button"
              onClick={() => {
                setTradeTab("futures");
                setFuturesConfirming(false);
                setFuturesError(null);
              }}
              style={{
                padding: "11px 14px",
                borderRadius: "8px",
                background: tradeTab === "futures" ? "var(--accent-ml)" : "var(--bg-main)",
                color: tradeTab === "futures" ? "#ffffff" : "var(--color-text-secondary)",
                border: `1px solid ${tradeTab === "futures" ? "var(--accent-ml)" : "var(--border-subtle)"}`,
                fontSize: "13.5px",
                fontWeight: "800",
                cursor: "pointer",
              }}
            >
              Buy Futures
            </button>
          </div>

          {/* Order Form Body */}
          {tradeTab === "stock" ? renderStockOrderForm(false) : renderFuturesOrderForm(false)}
        </div>
      )}

      {/* ============================================================= */}
      {/* MODE B: PORTFOLIO VIEW (Unified Positions List + Order History)*/}
      {/* ============================================================= */}
      {viewMode === "portfolio" && (
        <>
          <div
            className="glass-panel"
            style={{
              padding: "clamp(12px, 3vw, 18px)",
              display: "flex",
              flexDirection: "column",
              gap: "12px",
            }}
          >
            {/* Header Row */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <h2 style={{ fontSize: "16px", fontWeight: "800", margin: 0, color: "var(--color-text-primary)" }}>
                  Positions ({totalPositionsCount})
                </h2>
                <span
                  style={{
                    fontSize: "12px",
                    fontWeight: "800",
                    color: isProfit ? "var(--color-buy)" : "var(--color-sell)",
                    background: isProfit ? "rgba(5, 150, 105, 0.1)" : "rgba(220, 38, 38, 0.1)",
                    padding: "2px 8px",
                    borderRadius: "10px",
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {isProfit ? "+₹" : "-₹"}
                  {Math.abs(totalUnrealizedPnl).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>

              <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={() => openBuyStockModalForTicker()}
                  style={{
                    padding: "6px 12px",
                    borderRadius: "6px",
                    background: "var(--color-buy)",
                    color: "#ffffff",
                    border: "none",
                    fontSize: "12px",
                    fontWeight: "700",
                  }}
                >
                  + Buy Stock
                </button>
                <button
                  type="button"
                  onClick={() => openBuyFuturesModalForTicker()}
                  style={{
                    padding: "6px 12px",
                    borderRadius: "6px",
                    background: "var(--accent-ml)",
                    color: "#ffffff",
                    border: "none",
                    fontSize: "12px",
                    fontWeight: "700",
                  }}
                >
                  ⚡ Buy Futures
                </button>
              </div>
            </div>

            {/* Unified Open Positions List (Equity + Futures together, NO Holdings tab) */}
            {totalPositionsCount === 0 ? (
              <div
                style={{
                  padding: "32px 16px",
                  textAlign: "center",
                  background: "var(--bg-main)",
                  borderRadius: "8px",
                  border: "1px dashed var(--border-subtle)",
                }}
              >
                <div style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-text-primary)" }}>
                  No Open Positions
                </div>
                <div style={{ fontSize: "12px", color: "var(--color-text-muted)", marginTop: "4px" }}>
                  Place a simulated Buy Stock or Buy Futures order to open your first position.
                </div>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column" }}>
                {/* Equity Positions */}
                {equityHoldings.map((h: PaperHolding) => {
                  const posGain = h.unrealized_pnl >= 0;
                  const isClosing = closingIds.has(`EQ-${h.ticker}`);
                  const isConfirmingClose = confirmCloseEquityTicker === h.ticker;

                  return (
                    <div
                      key={`EQ-${h.ticker}`}
                      style={{
                        padding: "12px 2px",
                        borderBottom: "1px solid var(--border-subtle)",
                        display: "flex",
                        flexDirection: "column",
                        gap: "6px",
                      }}
                    >
                      {/* Row 1: Instrument Name & Unrealized P&L */}
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
                          <span
                            onClick={() => onSelectStock && onSelectStock(h.ticker)}
                            style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-text-primary)", cursor: "pointer" }}
                          >
                            {h.ticker}
                          </span>
                          <span
                            style={{
                              fontSize: "10px",
                              fontWeight: "700",
                              padding: "1px 6px",
                              borderRadius: "4px",
                              background: "var(--bg-main)",
                              color: "var(--color-text-muted)",
                              border: "1px solid var(--border-subtle)",
                            }}
                          >
                            EQUITY
                          </span>
                        </div>

                        <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                          <span style={{ fontSize: "14px", fontWeight: "800", color: posGain ? "var(--color-buy)" : "var(--color-sell)" }}>
                            {posGain ? "+₹" : "-₹"}
                            {Math.abs(h.unrealized_pnl).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </span>
                          <span style={{ fontSize: "11px", fontWeight: "700", color: posGain ? "var(--color-buy)" : "var(--color-sell)", marginLeft: "5px" }}>
                            ({posGain ? "+" : ""}
                            {h.unrealized_pnl_pct.toFixed(2)}%)
                          </span>
                        </div>
                      </div>

                      {/* Row 2: Qty, Avg Price, LTP */}
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: "6px",
                          fontSize: "12px",
                          color: "var(--color-text-secondary)",
                          fontVariantNumeric: "tabular-nums",
                        }}
                      >
                        <span>
                          Qty: <strong style={{ color: "var(--color-text-primary)" }}>{h.quantity}</strong>
                        </span>
                        <div style={{ display: "flex", gap: "10px" }}>
                          <span>
                            Avg: <strong style={{ color: "var(--color-text-primary)" }}>₹{h.avg_buy_price.toFixed(2)}</strong>
                          </span>
                          <span>
                            LTP: <strong style={{ color: "var(--color-text-primary)" }}>₹{h.current_price.toFixed(2)}</strong>
                          </span>
                        </div>
                      </div>

                      {/* Row 3: Actions (Buy More, Sell, Close Position) */}
                      <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: "6px", flexWrap: "wrap", paddingTop: "2px" }}>
                        {isConfirmingClose ? (
                          <>
                            <span style={{ fontSize: "11.5px", color: "var(--color-sell)", fontWeight: "700", marginRight: "4px" }}>
                              Close all {h.quantity} shares?
                            </span>
                            <button
                              type="button"
                              disabled={isClosing}
                              onClick={() => setConfirmCloseEquityTicker(null)}
                              style={{ padding: "4px 10px", fontSize: "11px", fontWeight: "700" }}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={isClosing}
                              onClick={() => handleCloseEquityPosition(h)}
                              style={{
                                padding: "4px 10px",
                                fontSize: "11px",
                                fontWeight: "800",
                                background: "var(--color-sell)",
                                color: "#ffffff",
                                border: "none",
                              }}
                            >
                              {isClosing ? "Closing..." : "Confirm Close"}
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => openBuyStockModalForTicker(h.ticker)}
                              style={{
                                padding: "4px 10px",
                                fontSize: "11.5px",
                                fontWeight: "700",
                                background: "rgba(5, 150, 105, 0.08)",
                                border: "1px solid rgba(5, 150, 105, 0.35)",
                                color: "var(--color-buy)",
                              }}
                            >
                              Buy More
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSellTicker(h.ticker);
                                setSellModalOpen(true);
                              }}
                              style={{
                                padding: "4px 10px",
                                fontSize: "11.5px",
                                fontWeight: "700",
                                background: "var(--bg-main)",
                                border: "1px solid var(--border-subtle)",
                                color: "var(--color-text-primary)",
                              }}
                            >
                              Sell
                            </button>
                            <button
                              type="button"
                              disabled={isClosing}
                              onClick={() => setConfirmCloseEquityTicker(h.ticker)}
                              style={{
                                padding: "4px 10px",
                                fontSize: "11.5px",
                                fontWeight: "700",
                                background: "rgba(220, 38, 38, 0.08)",
                                border: "1px solid rgba(220, 38, 38, 0.35)",
                                color: "var(--color-sell)",
                              }}
                            >
                              Close Position
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}

                {/* Futures Positions */}
                {futuresPositions.map((pos: FuturesPosition) => {
                  const posGain = pos.unrealized_pnl >= 0;
                  const isClosing = closingIds.has(pos.id);

                  return (
                    <div
                      key={pos.id}
                      style={{
                        padding: "12px 2px",
                        borderBottom: "1px solid var(--border-subtle)",
                        display: "flex",
                        flexDirection: "column",
                        gap: "6px",
                      }}
                    >
                      {/* Row 1: Contract Symbol & Unrealized P&L */}
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0, flexWrap: "wrap" }}>
                          <span
                            onClick={() => onSelectStock && onSelectStock(pos.ticker)}
                            style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-text-primary)", cursor: "pointer" }}
                          >
                            {pos.contract_symbol}
                          </span>
                          <span
                            style={{
                              fontSize: "10px",
                              fontWeight: "700",
                              padding: "1px 6px",
                              borderRadius: "4px",
                              background: "rgba(79, 70, 229, 0.1)",
                              color: "var(--accent-ml)",
                              border: "1px solid rgba(79, 70, 229, 0.25)",
                            }}
                          >
                            FUTURES
                          </span>
                          <span
                            style={{
                              fontSize: "10px",
                              fontWeight: "700",
                              color: pos.side === "BUY" ? "var(--color-buy)" : "var(--color-sell)",
                            }}
                          >
                            {pos.side}
                          </span>
                        </div>

                        <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                          <span style={{ fontSize: "14px", fontWeight: "800", color: posGain ? "var(--color-buy)" : "var(--color-sell)" }}>
                            {posGain ? "+₹" : "-₹"}
                            {Math.abs(pos.unrealized_pnl).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </span>
                          <span style={{ fontSize: "11px", fontWeight: "700", color: posGain ? "var(--color-buy)" : "var(--color-sell)", marginLeft: "5px" }}>
                            ({posGain ? "+" : ""}
                            {pos.unrealized_pnl_pct.toFixed(2)}%)
                          </span>
                        </div>
                      </div>

                      {/* Row 2: Lots / Qty / Expiry & Avg / LTP */}
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: "6px",
                          fontSize: "12px",
                          color: "var(--color-text-secondary)",
                          fontVariantNumeric: "tabular-nums",
                        }}
                      >
                        <span>
                          <strong style={{ color: "var(--color-text-primary)" }}>{pos.lots} {pos.lots === 1 ? "lot" : "lots"}</strong> ({pos.total_quantity.toLocaleString("en-IN")} qty) • Exp: {pos.expiry_formatted}
                        </span>
                        <div style={{ display: "flex", gap: "10px" }}>
                          <span>
                            Avg: <strong style={{ color: "var(--color-text-primary)" }}>₹{pos.entry_price.toFixed(2)}</strong>
                          </span>
                          <span>
                            LTP: <strong style={{ color: "var(--accent-ml)" }}>₹{pos.current_futures_price.toFixed(2)}</strong>
                          </span>
                        </div>
                      </div>

                      {/* Row 3: Actions (Buy More, Close Position) */}
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px", flexWrap: "wrap", paddingTop: "2px" }}>
                        <span style={{ fontSize: "11px", color: "var(--color-text-muted)" }}>
                          Margin: ₹{pos.margin_blocked.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                        </span>

                        <div style={{ display: "flex", gap: "6px" }}>
                          <button
                            type="button"
                            onClick={() => openBuyFuturesModalForTicker(pos.ticker)}
                            style={{
                              padding: "4px 10px",
                              fontSize: "11.5px",
                              fontWeight: "700",
                              background: "rgba(79, 70, 229, 0.08)",
                              border: "1px solid rgba(79, 70, 229, 0.35)",
                              color: "var(--accent-ml)",
                            }}
                          >
                            Buy More
                          </button>
                          <button
                            type="button"
                            disabled={isClosing}
                            onClick={() => handleCloseFutures(pos)}
                            style={{
                              padding: "4px 10px",
                              fontSize: "11.5px",
                              fontWeight: "700",
                              background: "rgba(220, 38, 38, 0.08)",
                              border: "1px solid rgba(220, 38, 38, 0.35)",
                              color: "var(--color-sell)",
                            }}
                          >
                            {isClosing ? "Closing..." : "Close Position"}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Pending Limit Futures Orders */}
            {(account?.pending_futures_orders?.length ?? 0) > 0 && (
              <div style={{ paddingTop: "10px", borderTop: "1px solid var(--border-subtle)" }}>
                <div style={{ fontSize: "12px", fontWeight: "700", color: "var(--color-text-primary)", marginBottom: "6px" }}>
                  Pending Orders ({account?.pending_futures_orders?.length ?? 0})
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {account!.pending_futures_orders!.map((ord: PendingFuturesOrder) => {
                    const isCancelling = cancellingIds.has(ord.id);
                    return (
                      <div
                        key={ord.id}
                        style={{
                          padding: "8px 10px",
                          borderRadius: "6px",
                          background: "var(--bg-main)",
                          border: "1px solid var(--border-subtle)",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: "6px",
                          fontSize: "12px",
                        }}
                      >
                        <span>
                          <strong>{ord.contract_symbol}</strong> {ord.side} Limit @ ₹{ord.limit_price.toFixed(2)} ({ord.total_quantity} qty)
                        </span>
                        <button
                          type="button"
                          disabled={isCancelling}
                          onClick={() => handleCancelPendingFutures(ord)}
                          style={{
                            padding: "3px 8px",
                            fontSize: "11px",
                            fontWeight: "700",
                            color: "var(--color-sell)",
                            borderColor: "var(--color-sell)",
                          }}
                        >
                          {isCancelling ? "..." : "Cancel"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Compact Order History */}
          <div className="glass-panel" style={{ padding: "clamp(12px, 3vw, 18px)", display: "flex", flexDirection: "column", gap: "10px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
              <h3 style={{ fontSize: "14px", fontWeight: "800", margin: 0, color: "var(--color-text-primary)" }}>
                Order History
              </h3>
              <div style={{ display: "flex", gap: "4px" }}>
                {(["ALL", "BUY", "SELL", "FUTURES"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setTxFilter(f)}
                    style={{
                      padding: "3px 8px",
                      fontSize: "11px",
                      fontWeight: "700",
                      borderRadius: "6px",
                      background: txFilter === f ? "var(--accent-ml)" : "var(--bg-main)",
                      color: txFilter === f ? "#ffffff" : "var(--color-text-secondary)",
                      border: `1px solid ${txFilter === f ? "var(--accent-ml)" : "var(--border-subtle)"}`,
                    }}
                  >
                    {f === "ALL" ? "All" : f}
                  </button>
                ))}
              </div>
            </div>

            {transactions.length === 0 ? (
              <div style={{ padding: "16px", textAlign: "center", fontSize: "12px", color: "var(--color-text-muted)" }}>
                No orders recorded yet.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column" }}>
                {transactions.slice(0, 15).map((tx) => {
                  const isBuy = tx.order_type === "BUY" || tx.order_type === "FUTURES_BUY";
                  return (
                    <div
                      key={tx.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        padding: "8px 2px",
                        borderBottom: "1px solid var(--border-subtle)",
                        fontSize: "12px",
                        gap: "8px",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                          <span
                            style={{
                              fontSize: "10px",
                              fontWeight: "800",
                              color: isBuy ? "var(--color-buy)" : "var(--color-sell)",
                            }}
                          >
                            {tx.order_type}
                          </span>
                          <strong style={{ color: "var(--color-text-primary)" }}>
                            {tx.contract_symbol || tx.ticker}
                          </strong>
                        </div>
                        <div style={{ fontSize: "11px", color: "var(--color-text-muted)" }}>
                          {tx.quantity} qty @ ₹{(tx.execution_price ?? 0).toFixed(2)} • {tx.formatted_time}
                        </div>
                      </div>
                      <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                        <div style={{ fontWeight: "700", color: "var(--color-text-primary)" }}>
                          ₹{(tx.total_amount ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                        </div>
                        {typeof tx.realized_pnl === "number" && tx.realized_pnl !== 0 && (
                          <div style={{ fontSize: "11px", fontWeight: "700", color: tx.realized_pnl >= 0 ? "var(--color-buy)" : "var(--color-sell)" }}>
                            {tx.realized_pnl >= 0 ? "+₹" : "-₹"}
                            {Math.abs(tx.realized_pnl).toFixed(2)}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      {/* BUY STOCK MODAL (Triggered from Portfolio "Buy More" / "+ Buy Stock") */}
      {buyStockModalOpen && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            backgroundColor: "rgba(0, 0, 0, 0.5)",
            backdropFilter: "blur(4px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
            padding: "16px",
          }}
          onClick={() => setBuyStockModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="glass-panel"
            style={{
              width: "100%",
              maxWidth: "460px",
              maxHeight: "90vh",
              padding: "18px",
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: "12px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0, fontSize: "16px", fontWeight: "800", color: "var(--color-text-primary)" }}>
                Buy Stock
              </h3>
              <button
                type="button"
                onClick={() => setBuyStockModalOpen(false)}
                style={{ background: "transparent", border: "none", fontSize: "16px", color: "var(--color-text-muted)" }}
              >
                ✕
              </button>
            </div>
            {renderStockOrderForm(true)}
          </div>
        </div>
      )}

      {/* BUY FUTURES MODAL (Triggered from Portfolio "Buy More" / "Buy Futures") */}
      {buyFuturesModalOpen && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            backgroundColor: "rgba(0, 0, 0, 0.5)",
            backdropFilter: "blur(4px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
            padding: "16px",
          }}
          onClick={() => setBuyFuturesModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="glass-panel"
            style={{
              width: "100%",
              maxWidth: "460px",
              maxHeight: "90vh",
              padding: "18px",
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: "12px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0, fontSize: "16px", fontWeight: "800", color: "var(--color-text-primary)" }}>
                Buy Futures
              </h3>
              <button
                type="button"
                onClick={() => setBuyFuturesModalOpen(false)}
                style={{ background: "transparent", border: "none", fontSize: "16px", color: "var(--color-text-muted)" }}
              >
                ✕
              </button>
            </div>
            {renderFuturesOrderForm(true)}
          </div>
        </div>
      )}

      {/* EQUITY SELL MODAL (Partial Sell) */}
      <TradeModal
        isOpen={sellModalOpen}
        onClose={() => setSellModalOpen(false)}
        ticker={sellTicker}
        initialOrderType="SELL"
        currentPrice={activeSellPrice}
        availableCash={availableCash}
        ownedQuantity={activeSellQty}
        userId={activeUser.id}
        onTradeExecuted={(updated) => {
          broadcastAccountUpdate(updated);
          setFeedbackBanner({
            type: "success",
            message: `Sell order executed for ${sellTicker}.`,
          });
        }}
      />
    </div>
  );
}
