"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  fetchCompanyOptionChain,
  fetchShortStraddleOpportunities,
  OptionChainLeg,
  OptionChainResponse,
  OptionContractReference,
  ShortStraddleScanResponse,
} from "../utils/api";
import {
  bsmPayoffAt,
  calculateNseCharges,
  computeAdaptiveStrangleStrikes,
  expiryPayoffAt,
  normCdf,
  OptionLeg,
  OutlookType,
  roundToStrikeStep,
} from "../utils/optionsMath";

interface SavedPaperStrangle {
  id: string;
  symbol: string;
  companyName: string;
  outlook: OutlookType;
  expiry: string;
  lots: number;
  lotSize: number;
  putStrike: number;
  callStrike: number;
  putLtp: number;
  callLtp: number;
  maxProfit: number;
  savedAt: string;
}

const fmtINR = (val: number) => {
  const sign = val < 0 ? "-" : "";
  return `${sign}₹${Math.abs(Math.round(val)).toLocaleString("en-IN")}`;
};

const STORAGE_KEY = "vanguard_saved_paper_strangles_v1";

export default function OptionsView() {
  const [data, setData] = useState<ShortStraddleScanResponse | null>(null);
  const [chainData, setChainData] = useState<OptionChainResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [chainLoading, setChainLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Searchable Stock Selector
  const [stockSearch, setStockSearch] = useState<string>("");
  const [dropdownOpen, setDropdownOpen] = useState<boolean>(false);
  const [selectedTicker, setSelectedTicker] = useState<string>("RELIANCE");
  const [selectedExpiry, setSelectedExpiry] = useState<string>("");

  // Adaptive Short Strangle State
  const [outlook, setOutlook] = useState<OutlookType>("neutral");
  const [lots, setLots] = useState<number>(1);
  const [putStrike, setPutStrike] = useState<number>(1300);
  const [callStrike, setCallStrike] = useState<number>(1500);
  const [putLtp, setPutLtp] = useState<number>(0);
  const [callLtp, setCallLtp] = useState<number>(0);
  const [isCustomQuotes, setIsCustomQuotes] = useState<boolean>(false);
  const [isCustomStrikes, setIsCustomStrikes] = useState<boolean>(false);

  // Paper Trade & Saved Strategies
  const [riskAck, setRiskAck] = useState<boolean>(false);
  const [savedStrategies, setSavedStrategies] = useState<SavedPaperStrangle[]>([]);
  const [paperFeedback, setPaperFeedback] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  const loadUniverse = async (expiry?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchShortStraddleOpportunities(expiry || undefined, false);
      setData(res);
      if (!expiry && res.selected_expiry) {
        setSelectedExpiry(res.selected_expiry);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load NIFTY 50 F&O universe.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadUniverse();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) setSavedStrategies(JSON.parse(raw));
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const stocksList = useMemo(() => data?.reference_contracts || [], [data]);

  const filteredStocks = useMemo(() => {
    const q = stockSearch.trim().toUpperCase();
    if (!q) return stocksList;
    return stocksList.filter(
      (s) => s.symbol.includes(q) || s.company_name.toUpperCase().includes(q)
    );
  }, [stocksList, stockSearch]);

  const selectedStock: OptionContractReference | undefined = useMemo(() => {
    return (
      stocksList.find((s) => s.ticker === selectedTicker || s.symbol === selectedTicker) ||
      stocksList[0]
    );
  }, [stocksList, selectedTicker]);

  const expiryInfo = useMemo(() => {
    const exps = chainData?.available_expiries || data?.available_expiries || [];
    return exps.find((e) => e.expiry_date === selectedExpiry) || exps[0];
  }, [chainData, data, selectedExpiry]);

  const loadOptionChain = useCallback(
    async (symbol: string, expiry?: string, forceRefresh = false) => {
      if (!symbol) return;
      setChainLoading(true);
      try {
        const res = await fetchCompanyOptionChain(symbol, expiry || undefined, forceRefresh);
        setChainData(res);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : "Failed to fetch option chain.");
      } finally {
        setChainLoading(false);
      }
    },
    []
  );

  // Fetch option chain when stock or expiry changes
  useEffect(() => {
    if (selectedStock?.symbol) {
      loadOptionChain(selectedStock.symbol, selectedExpiry || undefined, false);
    }
  }, [selectedStock?.symbol, selectedExpiry, loadOptionChain]);

  // Periodic refresh during market hours when live feed is active (every 45s)
  useEffect(() => {
    if (!selectedStock?.symbol || !chainData?.market_open || chainData.status !== "LIVE") return;
    const timer = setInterval(() => {
      loadOptionChain(selectedStock.symbol, selectedExpiry || undefined, true);
    }, 45000);
    return () => clearInterval(timer);
  }, [selectedStock?.symbol, selectedExpiry, chainData?.market_open, chainData?.status, loadOptionChain]);

  const spot = chainData?.spot_price || selectedStock?.spot_price || 0;
  const lotSize = chainData?.lot_size || selectedStock?.lot_size || 0;
  const dte = Math.max(1, expiryInfo?.days_to_expiry ?? 30);

  const suggested = useMemo(() => {
    return computeAdaptiveStrangleStrikes(spot || 1400, outlook);
  }, [spot, outlook]);

  const lookupChainLegs = useCallback(
    (pStrike: number, cStrike: number): { peLeg: OptionChainLeg | null; ceLeg: OptionChainLeg | null } => {
      const strikes = chainData?.strikes || [];
      if (strikes.length === 0) return { peLeg: null, ceLeg: null };
      const peRow = strikes.reduce((best, cur) =>
        Math.abs(cur.strike - pStrike) < Math.abs(best.strike - pStrike) ? cur : best
      );
      const ceRow = strikes.reduce((best, cur) =>
        Math.abs(cur.strike - cStrike) < Math.abs(best.strike - cStrike) ? cur : best
      );
      return { peLeg: peRow?.pe || null, ceLeg: ceRow?.ce || null };
    },
    [chainData]
  );

  const applySuggested = useCallback(
    (targetSpot: number, targetOutlook: OutlookType) => {
      if (!targetSpot) return;
      const s = computeAdaptiveStrangleStrikes(targetSpot, targetOutlook);
      const strikes = chainData?.strikes || [];
      let nextPut = s.putStrike;
      let nextCall = s.callStrike;
      let nextPutLtp = 0;
      let nextCallLtp = 0;

      if (strikes.length > 0) {
        const peRow = strikes.reduce((best, cur) =>
          Math.abs(cur.strike - s.putStrike) < Math.abs(best.strike - s.putStrike) ? cur : best
        );
        const ceRow = strikes.reduce((best, cur) =>
          Math.abs(cur.strike - s.callStrike) < Math.abs(best.strike - s.callStrike) ? cur : best
        );
        nextPut = peRow.strike;
        nextCall = ceRow.strike;
        nextPutLtp = peRow.pe?.ltp ?? 0;
        nextCallLtp = ceRow.ce?.ltp ?? 0;
      }

      setPutStrike(nextPut);
      setCallStrike(nextCall);
      setPutLtp(nextPutLtp);
      setCallLtp(nextCallLtp);
      setIsCustomStrikes(false);
      setIsCustomQuotes(false);
      setPaperFeedback(null);
    },
    [chainData]
  );

  // Sync suggested strikes & real premiums when stock, outlook, or option-chain payload updates
  useEffect(() => {
    if (spot > 0 && !isCustomStrikes) {
      applySuggested(spot, outlook);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedStock?.ticker, outlook, chainData]);

  // Reset custom flags when switching stock or outlook
  const handleSelectStock = (ticker: string) => {
    setIsCustomStrikes(false);
    setIsCustomQuotes(false);
    setSelectedTicker(ticker);
    setDropdownOpen(false);
    setStockSearch("");
  };

  const handleSelectOutlook = (nextOutlook: OutlookType) => {
    setIsCustomStrikes(false);
    setIsCustomQuotes(false);
    setOutlook(nextOutlook);
  };

  const updateStrikesFromChain = (nextPut: number, nextCall: number) => {
    setPutStrike(nextPut);
    setCallStrike(nextCall);
    setIsCustomStrikes(true);
    if (!isCustomQuotes && chainData?.strikes && chainData.strikes.length > 0) {
      const { peLeg, ceLeg } = lookupChainLegs(nextPut, nextCall);
      setPutLtp(peLeg?.ltp ?? 0);
      setCallLtp(ceLeg?.ltp ?? 0);
    }
  };

  const activeLegs = useMemo(
    () => lookupChainLegs(putStrike, callStrike),
    [lookupChainLegs, putStrike, callStrike]
  );

  const hasMarketQuotes = Boolean(
    chainData &&
      chainData.strikes.length > 0 &&
      activeLegs.peLeg !== null &&
      activeLegs.ceLeg !== null &&
      !isCustomQuotes
  );

  const activeIvPct = useMemo(() => {
    const ivs = [activeLegs.peLeg?.iv, activeLegs.ceLeg?.iv].filter(
      (v): v is number => typeof v === "number" && v > 0
    );
    if (ivs.length > 0) return ivs.reduce((a, b) => a + b, 0) / ivs.length;
    return selectedStock?.hv20 ? Math.max(12, selectedStock.hv20) : null;
  }, [activeLegs, selectedStock?.hv20]);

  const qty = lotSize * Math.max(1, lots);

  const legs: OptionLeg[] = useMemo(
    () => [
      { id: "sell_pe", label: "Sell Put", type: "P", action: "SELL", strike: putStrike, ltp: putLtp },
      { id: "sell_ce", label: "Sell Call", type: "C", action: "SELL", strike: callStrike, ltp: callLtp },
    ],
    [putStrike, putLtp, callStrike, callLtp]
  );

  const hasValidPremiums = putLtp > 0 && callLtp > 0;
  const charges = useMemo(() => (hasValidPremiums ? calculateNseCharges(legs, qty) : 0), [hasValidPremiums, legs, qty]);
  const totalPremiumPerShare = putLtp + callLtp;
  const grossCredit = totalPremiumPerShare * qty;
  const maxProfit = hasValidPremiums ? Math.round(grossCredit - charges) : 0;
  const lowerBreakeven = hasValidPremiums ? Math.max(0, +(putStrike - totalPremiumPerShare).toFixed(2)) : 0;
  const upperBreakeven = hasValidPremiums ? +(callStrike + totalPremiumPerShare).toFixed(2) : 0;
  const estMargin = spot > 0 ? Math.round(spot * qty * 0.21) : 0;

  const popPct = useMemo(() => {
    if (!hasValidPremiums || !spot || !activeIvPct || upperBreakeven <= lowerBreakeven || lowerBreakeven <= 0) {
      return null;
    }
    const sigma = Math.max(0.05, activeIvPct / 100);
    const T = dte / 365;
    const zU = Math.log(upperBreakeven / spot) / (sigma * Math.sqrt(T));
    const zL = Math.log(lowerBreakeven / spot) / (sigma * Math.sqrt(T));
    return Math.max(5, Math.min(95, (normCdf(zU) - normCdf(zL)) * 100));
  }, [hasValidPremiums, spot, activeIvPct, lowerBreakeven, upperBreakeven, dte]);

  // Draw Payoff Chart
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !spot) return;

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.parentElement?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      canvas.width = rect.width * dpr;
      canvas.height = rect.height * dpr;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.scale(dpr, dpr);

      const cs = getComputedStyle(document.documentElement);
      const cFg = cs.getPropertyValue("--color-text-primary").trim() || "#1e293b";
      const cMuted = cs.getPropertyValue("--color-text-muted").trim() || "#64748b";
      const cBorder = cs.getPropertyValue("--border-subtle").trim() || "#cbd5e1";
      const cBuy = cs.getPropertyValue("--color-buy").trim() || "#10b981";
      const cSell = cs.getPropertyValue("--color-sell").trim() || "#ef4444";
      const cAccent = cs.getPropertyValue("--accent-ml").trim() || "#4f46e5";

      const W = rect.width;
      const H = rect.height;
      ctx.clearRect(0, 0, W, H);

      if (!hasValidPremiums) {
        ctx.fillStyle = cMuted;
        ctx.font = "12px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(
          "Awaiting real CE & PE premiums (configure Groww API credentials or enter manual LTPs)",
          W / 2,
          H / 2
        );
        return;
      }

      const padL = 68;
      const padR = 18;
      const padT = 24;
      const padB = 30;
      const pw = W - padL - padR;
      const ph = H - padT - padB;

      const wingSpan = Math.max(Math.abs(callStrike - putStrike) * 1.15, spot * 0.16);
      const minX = Math.max(1, Math.min(lowerBreakeven, spot) - wingSpan * 0.45);
      const maxX = Math.max(upperBreakeven, spot) + wingSpan * 0.45;
      const N = 120;
      const xs: number[] = [];
      const expYs: number[] = [];
      const curYs: number[] = [];
      let minY = 0;
      let maxY = 0;

      const T_cur = Math.max(1, Math.round(dte * 0.7)) / 365;
      const sigma = Math.max(0.05, (activeIvPct || 22) / 100);

      for (let i = 0; i <= N; i++) {
        const px = minX + (i / N) * (maxX - minX);
        const ey = expiryPayoffAt(px, legs, qty, charges);
        const cy = bsmPayoffAt(px, legs, qty, T_cur, sigma, charges).pnl;
        xs.push(px);
        expYs.push(ey);
        curYs.push(cy);
        minY = Math.min(minY, ey, cy);
        maxY = Math.max(maxY, ey, cy);
      }

      const padY = Math.max(2000, (maxY - minY) * 0.15);
      minY -= padY;
      maxY += padY;

      const xToPx = (x: number) => padL + ((x - minX) / (maxX - minX)) * pw;
      const yToPx = (y: number) => padT + ((maxY - y) / (maxY - minY)) * ph;
      const zeroY = yToPx(0);

      ctx.strokeStyle = cBorder;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, zeroY);
      ctx.lineTo(W - padR, zeroY);
      ctx.stroke();

      for (let i = 0; i < N; i++) {
        const x1 = xToPx(xs[i]);
        const x2 = xToPx(xs[i + 1]);
        const y1 = yToPx(expYs[i]);
        const y2 = yToPx(expYs[i + 1]);
        ctx.fillStyle = expYs[i] + expYs[i + 1] >= 0 ? "rgba(16, 185, 129, 0.16)" : "rgba(239, 68, 68, 0.15)";
        ctx.beginPath();
        ctx.moveTo(x1, zeroY);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x2, zeroY);
        ctx.closePath();
        ctx.fill();
      }

      ctx.strokeStyle = cBuy;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      xs.forEach((x, i) => {
        const px = xToPx(x);
        const py = yToPx(expYs[i]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      ctx.strokeStyle = cAccent;
      ctx.lineWidth = 1.8;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      xs.forEach((x, i) => {
        const px = xToPx(x);
        const py = yToPx(curYs[i]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.setLineDash([]);

      const drawMarker = (val: number, color: string, label: string, yOffset: number) => {
        if (val < minX || val > maxX) return;
        const px = xToPx(val);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(px, padT);
        ctx.lineTo(px, H - padB);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = color;
        ctx.font = "10px monospace";
        ctx.textAlign = "center";
        ctx.fillText(label, px, padT + yOffset);
      };

      drawMarker(putStrike, cSell, `Put ${putStrike}`, 10);
      drawMarker(spot, cFg, `Spot ${Math.round(spot)}`, 10);
      drawMarker(callStrike, cSell, `Call ${callStrike}`, 10);
      drawMarker(lowerBreakeven, cMuted, `LBE ${Math.round(lowerBreakeven)}`, 22);
      drawMarker(upperBreakeven, cMuted, `UBE ${Math.round(upperBreakeven)}`, 22);

      ctx.fillStyle = cMuted;
      ctx.font = "10px monospace";
      ctx.textAlign = "right";
      [minY, 0, maxY].forEach((yv) => ctx.fillText(fmtINR(yv), padL - 6, yToPx(yv) + 3));

      ctx.textAlign = "center";
      for (let k = 0; k <= 4; k++) {
        const xv = minX + (k / 4) * (maxX - minX);
        ctx.fillText(`₹${Math.round(xv)}`, xToPx(xv), H - 8);
      }
    };

    draw();
    window.addEventListener("resize", draw);
    return () => window.removeEventListener("resize", draw);
  }, [hasValidPremiums, spot, putStrike, callStrike, lowerBreakeven, upperBreakeven, legs, qty, charges, dte, activeIvPct]);

  const handleSavePaperTrade = () => {
    if (!selectedStock) return;
    if (!hasValidPremiums) {
      setPaperFeedback("Cannot save paper trade without valid Put & Call premiums.");
      return;
    }
    if (!riskAck) {
      setPaperFeedback("Please acknowledge the unlimited-loss & physical-settlement risk warning first.");
      return;
    }
    const entry: SavedPaperStrangle = {
      id: `STR-${Date.now().toString(36).toUpperCase()}`,
      symbol: selectedStock.symbol,
      companyName: selectedStock.company_name,
      outlook,
      expiry: expiryInfo?.expiry_formatted || selectedExpiry,
      lots,
      lotSize,
      putStrike,
      callStrike,
      putLtp,
      callLtp,
      maxProfit,
      savedAt: new Date().toLocaleTimeString("en-IN"),
    };
    const updated = [entry, ...savedStrategies].slice(0, 10);
    setSavedStrategies(updated);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // ignore storage errors
    }
    setPaperFeedback(`Saved Paper Short Strangle for ${selectedStock.symbol} (${outlook.toUpperCase()} • ${lots} lot).`);
  };

  if (loading && !data) {
    return (
      <div className="glass-panel" style={{ padding: "32px", textAlign: "center", fontSize: "13px", color: "var(--color-text-muted)" }}>
        Loading NIFTY 50 F&amp;O stocks &amp; contract specifications...
      </div>
    );
  }

  const statusBadge = (() => {
    const st = chainData?.status;
    if (st === "LIVE") return { text: "LIVE OPTION CHAIN", bg: "rgba(16, 185, 129, 0.14)", color: "var(--color-buy)" };
    if (st === "MARKET_CLOSED") return { text: "MARKET CLOSED (LATEST SESSION)", bg: "rgba(245, 158, 11, 0.14)", color: "#d97706" };
    if (st === "STALE") return { text: "STALE (RETAINED LAST VALID)", bg: "rgba(245, 158, 11, 0.18)", color: "#d97706" };
    if (st === "MISSING_CREDENTIALS") return { text: "API CREDENTIALS MISSING", bg: "rgba(239, 68, 68, 0.12)", color: "var(--color-sell)" };
    return { text: "OPTION CHAIN UNAVAILABLE", bg: "rgba(239, 68, 68, 0.12)", color: "var(--color-sell)" };
  })();

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      {/* Data Freshness & Provider Status Banner */}
      <div
        className="glass-panel"
        style={{
          padding: "10px 14px",
          display: "flex",
          flexDirection: "column",
          gap: "6px",
          border: chainData?.status === "LIVE" ? "1px solid rgba(16, 185, 129, 0.35)" : "1px solid rgba(245, 158, 11, 0.45)",
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "8px", fontSize: "11px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <span
              style={{
                padding: "2px 8px",
                borderRadius: "6px",
                fontWeight: "800",
                background: statusBadge.bg,
                color: statusBadge.color,
              }}
            >
              {statusBadge.text}
            </span>
            <span style={{ color: "var(--color-text-secondary)" }}>
              Provider: <strong>{chainData?.data_provider || "Groww Trade API (v1)"}</strong>
            </span>
          </div>
          <div style={{ color: "var(--color-text-muted)" }}>
            Last Update: <strong>{chainData?.last_updated_formatted || data?.last_updated_formatted || "—"}</strong>
            {chainData?.premium_timestamp_formatted && (
              <> &middot; Premium Timestamp: <strong>{chainData.premium_timestamp_formatted}</strong></>
            )}
          </div>
        </div>

        {(chainData?.error_message || chainData?.config_message) && (
          <div style={{ fontSize: "11px", color: "var(--color-text-secondary)", lineHeight: 1.4 }}>
            {chainData.error_message} {chainData.config_message && <strong>{chainData.config_message}</strong>}{" "}
            You can still enter manual CE &amp; PE LTPs below for paper-trading calculations.
          </div>
        )}
      </div>

      {/* Top Section: Stock Selection & Information */}
      <div className="glass-panel" style={{ padding: "clamp(12px, 3vw, 16px)", display: "flex", flexDirection: "column", gap: "12px" }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "12px" }}>
          {/* Searchable Dropdown */}
          <div ref={dropdownRef} style={{ position: "relative", minWidth: "260px", flex: "1 1 280px", maxWidth: "420px" }}>
            <div style={{ fontSize: "11px", color: "var(--color-text-muted)", fontWeight: "700", marginBottom: "4px" }}>
              SELECT NIFTY 50 F&amp;O STOCK ({stocksList.length} ELIGIBLE)
            </div>
            <button
              type="button"
              onClick={() => setDropdownOpen((o) => !o)}
              style={{
                width: "100%",
                padding: "9px 12px",
                borderRadius: "8px",
                border: "1px solid var(--border-subtle)",
                background: "var(--bg-main)",
                color: "var(--color-text-primary)",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                fontSize: "13px",
                fontWeight: "700",
                cursor: "pointer",
              }}
            >
              <span>
                {selectedStock ? `${selectedStock.symbol} — ${selectedStock.company_name}` : "Select a NIFTY 50 Stock"}
              </span>
              <span style={{ fontSize: "11px", color: "var(--color-text-muted)" }}>{dropdownOpen ? "▲" : "▼"}</span>
            </button>

            {dropdownOpen && (
              <div
                style={{
                  position: "absolute",
                  top: "100%",
                  left: 0,
                  right: 0,
                  marginTop: "4px",
                  zIndex: 50,
                  borderRadius: "10px",
                  border: "1px solid var(--border-subtle)",
                  background: "var(--bg-card)",
                  boxShadow: "0 12px 28px rgba(0,0,0,0.22)",
                  overflow: "hidden",
                }}
              >
                <div style={{ padding: "8px", borderBottom: "1px solid var(--border-subtle)" }}>
                  <input
                    type="text"
                    autoFocus
                    value={stockSearch}
                    onChange={(e) => setStockSearch(e.target.value)}
                    placeholder="Search symbol or company..."
                    style={{
                      width: "100%",
                      padding: "7px 10px",
                      borderRadius: "6px",
                      border: "1px solid var(--border-subtle)",
                      background: "var(--bg-main)",
                      color: "var(--color-text-primary)",
                      fontSize: "12px",
                    }}
                  />
                </div>
                <div style={{ maxHeight: "260px", overflowY: "auto" }}>
                  {filteredStocks.length === 0 ? (
                    <div style={{ padding: "12px", fontSize: "12px", color: "var(--color-text-muted)", textAlign: "center" }}>
                      No active F&amp;O stock matches &ldquo;{stockSearch}&rdquo;.
                    </div>
                  ) : (
                    filteredStocks.map((s) => (
                      <button
                        key={s.ticker}
                        type="button"
                        onClick={() => handleSelectStock(s.ticker)}
                        style={{
                          width: "100%",
                          padding: "8px 12px",
                          border: "none",
                          borderBottom: "1px solid var(--border-subtle)",
                          background: s.ticker === selectedStock?.ticker ? "rgba(79, 70, 229, 0.1)" : "transparent",
                          color: "var(--color-text-primary)",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          textAlign: "left",
                          cursor: "pointer",
                          fontSize: "12px",
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: "800" }}>{s.symbol}</div>
                          <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>{s.company_name}</div>
                        </div>
                        <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                          <div style={{ fontWeight: "700" }}>₹{s.spot_price.toLocaleString("en-IN")}</div>
                          <div style={{ fontSize: "10px", color: s.change_pct >= 0 ? "var(--color-buy)" : "var(--color-sell)" }}>
                            {s.change_pct >= 0 ? "+" : ""}
                            {s.change_pct.toFixed(2)}% &middot; Lot {s.lot_size}
                          </div>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Selected Stock Snapshot */}
          {selectedStock && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "16px", alignItems: "center" }}>
              <div>
                <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>SPOT PRICE</div>
                <div style={{ fontSize: "17px", fontWeight: "900", fontVariantNumeric: "tabular-nums" }}>
                  ₹{spot.toLocaleString("en-IN")}{" "}
                  <span style={{ fontSize: "12px", color: selectedStock.change_pct >= 0 ? "var(--color-buy)" : "var(--color-sell)" }}>
                    ({selectedStock.change_pct >= 0 ? "+" : ""}
                    {selectedStock.change_pct.toFixed(2)}%)
                  </span>
                </div>
              </div>
              <div>
                <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>LOT SIZE</div>
                <div style={{ fontSize: "14px", fontWeight: "800" }}>{lotSize} sh</div>
              </div>
              <div>
                <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>STRIKE STEP</div>
                <div style={{ fontSize: "14px", fontWeight: "800" }}>₹{suggested.strikeStep}</div>
              </div>
              <div>
                <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>EXPIRY</div>
                <div style={{ fontSize: "14px", fontWeight: "800" }}>{expiryInfo?.expiry_formatted || "—"}</div>
              </div>
              <button
                type="button"
                onClick={() => selectedStock && loadOptionChain(selectedStock.symbol, selectedExpiry || undefined, true)}
                disabled={chainLoading}
                style={{
                  padding: "7px 12px",
                  borderRadius: "8px",
                  border: "1px solid var(--border-subtle)",
                  background: "var(--accent-ml)",
                  color: "#ffffff",
                  fontSize: "12px",
                  fontWeight: "700",
                  cursor: chainLoading ? "not-allowed" : "pointer",
                  opacity: chainLoading ? 0.7 : 1,
                }}
              >
                {chainLoading ? "Refreshing..." : "Refresh Option Chain"}
              </button>
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="glass-panel" style={{ padding: "12px", color: "var(--color-sell)", fontSize: "12px" }}>
          {error}
        </div>
      )}

      {/* Middle Section: Three Large Selectable Market Outlook Cards */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "10px" }}>
        {[
          { id: "neutral" as OutlookType, title: "Neutral", subtitle: "Sideways movement expected", rule: "Put −100 pts / Call +100 pts", accent: "var(--accent-ml)" },
          { id: "bullish" as OutlookType, title: "Bullish", subtitle: "Mild upward movement expected", rule: "Put −50 pts / Call +150 pts", accent: "var(--color-buy)" },
          { id: "bearish" as OutlookType, title: "Bearish", subtitle: "Mild downward movement expected", rule: "Put −150 pts / Call +50 pts", accent: "var(--color-sell)" },
        ].map((card) => {
          const isSelected = outlook === card.id;
          const preview = computeAdaptiveStrangleStrikes(spot || 1400, card.id);
          return (
            <button
              key={card.id}
              type="button"
              onClick={() => handleSelectOutlook(card.id)}
              className="glass-panel"
              style={{
                padding: "14px 16px",
                textAlign: "left",
                cursor: "pointer",
                border: isSelected ? `2px solid ${card.accent}` : "1px solid var(--border-subtle)",
                background: isSelected ? "rgba(79, 70, 229, 0.06)" : "var(--bg-card)",
                display: "flex",
                flexDirection: "column",
                gap: "4px",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: "15px", fontWeight: "800", color: card.accent }}>{card.title}</span>
                {isSelected && (
                  <span style={{ fontSize: "10px", fontWeight: "800", padding: "2px 7px", borderRadius: "6px", background: card.accent, color: "#fff" }}>
                    ACTIVE
                  </span>
                )}
              </div>
              <div style={{ fontSize: "11px", color: "var(--color-text-secondary)" }}>{card.subtitle}</div>
              <div style={{ fontSize: "11px", color: "var(--color-text-muted)", marginTop: "2px" }}>
                Rule: {card.rule} {preview.isScaled ? "(scaled)" : ""}
              </div>
              <div style={{ fontSize: "12px", fontWeight: "800", color: "var(--color-text-primary)", marginTop: "2px" }}>
                Sell ₹{preview.putStrike} PE &amp; ₹{preview.callStrike} CE
              </div>
            </button>
          );
        })}
      </div>

      {/* Strategy Output Metrics */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: "8px" }}>
        {[
          { label: "Sell Put Strike", val: `₹${putStrike}`, color: "var(--color-sell)" },
          { label: "Sell Call Strike", val: `₹${callStrike}`, color: "var(--color-sell)" },
          { label: isCustomQuotes ? "Put LTP (Manual)" : "Put Premium", val: putLtp > 0 ? `₹${putLtp.toFixed(2)}` : "—", color: "var(--color-text-primary)" },
          { label: isCustomQuotes ? "Call LTP (Manual)" : "Call Premium", val: callLtp > 0 ? `₹${callLtp.toFixed(2)}` : "—", color: "var(--color-text-primary)" },
          { label: "Total Premium", val: hasValidPremiums ? `₹${totalPremiumPerShare.toFixed(2)}` : "—", color: "var(--color-buy)" },
          { label: "Max Profit (Net)", val: hasValidPremiums ? fmtINR(maxProfit) : "—", color: "var(--color-buy)" },
          { label: "Lower Breakeven", val: hasValidPremiums ? `₹${lowerBreakeven}` : "—", color: "var(--color-text-primary)" },
          { label: "Upper Breakeven", val: hasValidPremiums ? `₹${upperBreakeven}` : "—", color: "var(--color-text-primary)" },
          { label: "Est. Margin", val: estMargin > 0 ? fmtINR(estMargin) : "—", color: "var(--color-text-primary)" },
          { label: "Prob. of Profit", val: popPct !== null ? `${popPct.toFixed(1)}%` : "—", color: "var(--accent-ml)" },
        ].map((m) => (
          <div key={m.label} className="glass-panel" style={{ padding: "9px 10px", display: "flex", flexDirection: "column", gap: "2px" }}>
            <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>{m.label}</div>
            <div style={{ fontSize: "14px", fontWeight: "800", color: m.color, fontVariantNumeric: "tabular-nums" }}>
              {m.val}
            </div>
          </div>
        ))}
      </div>

      {/* Live OI, Volume & Greeks Strip (when real option-chain leg data is available) */}
      {(activeLegs.peLeg || activeLegs.ceLeg) && (
        <div className="glass-panel" style={{ padding: "10px 14px", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "10px", fontSize: "11px" }}>
          <div>
            <strong style={{ color: "var(--color-sell)" }}>PUT ({putStrike} PE) Market Data:</strong>{" "}
            OI {activeLegs.peLeg?.open_interest.toLocaleString("en-IN") ?? "—"} &middot; Vol {activeLegs.peLeg?.volume.toLocaleString("en-IN") ?? "—"} &middot; IV {activeLegs.peLeg?.iv !== null && activeLegs.peLeg?.iv !== undefined ? `${activeLegs.peLeg.iv}%` : "—"} &middot; Δ {activeLegs.peLeg?.delta ?? "—"} &middot; Θ {activeLegs.peLeg?.theta ?? "—"}
          </div>
          <div>
            <strong style={{ color: "var(--color-sell)" }}>CALL ({callStrike} CE) Market Data:</strong>{" "}
            OI {activeLegs.ceLeg?.open_interest.toLocaleString("en-IN") ?? "—"} &middot; Vol {activeLegs.ceLeg?.volume.toLocaleString("en-IN") ?? "—"} &middot; IV {activeLegs.ceLeg?.iv !== null && activeLegs.ceLeg?.iv !== undefined ? `${activeLegs.ceLeg.iv}%` : "—"} &middot; Δ {activeLegs.ceLeg?.delta ?? "—"} &middot; Θ {activeLegs.ceLeg?.theta ?? "—"}
          </div>
        </div>
      )}

      {/* Main Content: Payoff Graph + Simple Trade Configuration */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(310px, 1fr))", gap: "14px" }}>
        {/* Payoff Graph */}
        <div className="glass-panel" style={{ padding: "clamp(12px, 3vw, 16px)", display: "flex", flexDirection: "column", gap: "10px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "6px" }}>
            <div>
              <div style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-text-primary)" }}>
                Short Strangle Payoff Graph
              </div>
              <div style={{ fontSize: "11px", color: "var(--color-text-muted)" }}>
                {hasMarketQuotes ? "Using Groww Trade API market LTPs" : isCustomQuotes ? "Using manual user-entered LTPs" : "Enter manual LTPs or connect Groww API"}
              </div>
            </div>
            {isCustomStrikes && (
              <span style={{ fontSize: "10px", fontWeight: "700", color: "var(--accent-ml)" }}>CUSTOM STRIKES</span>
            )}
          </div>

          <div style={{ width: "100%", height: "300px", position: "relative" }}>
            <canvas ref={canvasRef} style={{ width: "100%", height: "100%", display: "block" }} />
          </div>
        </div>

        {/* Simple Trade Configuration & Paper Trade */}
        <div className="glass-panel" style={{ padding: "clamp(12px, 3vw, 16px)", display: "flex", flexDirection: "column", gap: "12px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-text-primary)" }}>
              Trade Configuration
            </div>
            <button
              type="button"
              onClick={() => applySuggested(spot, outlook)}
              style={{
                padding: "4px 10px",
                borderRadius: "6px",
                border: "1px solid var(--border-subtle)",
                background: "var(--bg-main)",
                color: "var(--accent-ml)",
                fontSize: "11px",
                fontWeight: "700",
                cursor: "pointer",
              }}
            >
              Reset to Suggested Strikes
            </button>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
            <div>
              <div style={{ fontSize: "10px", color: "var(--color-text-muted)", marginBottom: "4px" }}>Expiry Date</div>
              <select
                value={selectedExpiry}
                onChange={(e) => setSelectedExpiry(e.target.value)}
                style={{
                  width: "100%",
                  padding: "7px 8px",
                  borderRadius: "8px",
                  border: "1px solid var(--border-subtle)",
                  background: "var(--bg-main)",
                  color: "var(--color-text-primary)",
                  fontSize: "12px",
                }}
              >
                {(chainData?.available_expiries || data?.available_expiries || []).map((exp) => (
                  <option key={exp.expiry_date} value={exp.expiry_date}>
                    {exp.expiry_formatted} ({exp.days_to_expiry}d)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div style={{ fontSize: "10px", color: "var(--color-text-muted)", marginBottom: "4px" }}>
                Lots (1 Lot = {lotSize})
              </div>
              <input
                type="number"
                min={1}
                max={50}
                value={lots}
                onChange={(e) => setLots(Math.max(1, parseInt(e.target.value || "1", 10)))}
                style={{
                  width: "100%",
                  padding: "7px 8px",
                  borderRadius: "8px",
                  border: "1px solid var(--border-subtle)",
                  background: "var(--bg-main)",
                  color: "var(--color-text-primary)",
                  fontSize: "12px",
                }}
              />
            </div>
          </div>

          {/* Put & Call Strike + Manual LTP Controls */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
            <div style={{ padding: "10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
              <div style={{ fontSize: "11px", fontWeight: "800", color: "var(--color-sell)", marginBottom: "6px" }}>
                SELL PUT LEG ({qty} Qty)
              </div>
              <div style={{ fontSize: "10px", color: "var(--color-text-muted)", marginBottom: "3px" }}>Put Strike (₹)</div>
              <div style={{ display: "flex", gap: "4px", marginBottom: "8px" }}>
                <button
                  type="button"
                  onClick={() => updateStrikesFromChain(Math.max(suggested.strikeStep, putStrike - suggested.strikeStep), callStrike)}
                  style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid var(--border-subtle)", background: "var(--bg-card)", cursor: "pointer" }}
                >
                  −
                </button>
                <input
                  type="number"
                  step={suggested.strikeStep}
                  value={putStrike}
                  onChange={(e) =>
                    updateStrikesFromChain(
                      roundToStrikeStep(Number(e.target.value) || putStrike, suggested.strikeStep),
                      callStrike
                    )
                  }
                  style={{
                    width: "100%",
                    padding: "4px 6px",
                    borderRadius: "6px",
                    border: "1px solid var(--border-subtle)",
                    background: "var(--bg-card)",
                    color: "var(--color-text-primary)",
                    fontSize: "12px",
                    textAlign: "center",
                  }}
                />
                <button
                  type="button"
                  onClick={() => updateStrikesFromChain(putStrike + suggested.strikeStep, callStrike)}
                  style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid var(--border-subtle)", background: "var(--bg-card)", cursor: "pointer" }}
                >
                  +
                </button>
              </div>
              <div style={{ fontSize: "10px", color: "var(--color-text-muted)", marginBottom: "3px" }}>
                {isCustomQuotes ? "Put LTP (Manual ₹)" : "Put LTP (Market ₹)"}
              </div>
              <input
                type="number"
                step="0.05"
                min="0"
                value={putLtp || ""}
                placeholder="Enter Put LTP"
                onChange={(e) => {
                  setPutLtp(Math.max(0, Number(e.target.value) || 0));
                  setIsCustomQuotes(true);
                }}
                style={{
                  width: "100%",
                  padding: "5px 8px",
                  borderRadius: "6px",
                  border: "1px solid var(--border-subtle)",
                  background: "var(--bg-card)",
                  color: "var(--color-text-primary)",
                  fontSize: "12px",
                }}
              />
            </div>

            <div style={{ padding: "10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
              <div style={{ fontSize: "11px", fontWeight: "800", color: "var(--color-sell)", marginBottom: "6px" }}>
                SELL CALL LEG ({qty} Qty)
              </div>
              <div style={{ fontSize: "10px", color: "var(--color-text-muted)", marginBottom: "3px" }}>Call Strike (₹)</div>
              <div style={{ display: "flex", gap: "4px", marginBottom: "8px" }}>
                <button
                  type="button"
                  onClick={() => updateStrikesFromChain(putStrike, Math.max(putStrike + suggested.strikeStep, callStrike - suggested.strikeStep))}
                  style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid var(--border-subtle)", background: "var(--bg-card)", cursor: "pointer" }}
                >
                  −
                </button>
                <input
                  type="number"
                  step={suggested.strikeStep}
                  value={callStrike}
                  onChange={(e) =>
                    updateStrikesFromChain(
                      putStrike,
                      roundToStrikeStep(Number(e.target.value) || callStrike, suggested.strikeStep)
                    )
                  }
                  style={{
                    width: "100%",
                    padding: "4px 6px",
                    borderRadius: "6px",
                    border: "1px solid var(--border-subtle)",
                    background: "var(--bg-card)",
                    color: "var(--color-text-primary)",
                    fontSize: "12px",
                    textAlign: "center",
                  }}
                />
                <button
                  type="button"
                  onClick={() => updateStrikesFromChain(putStrike, callStrike + suggested.strikeStep)}
                  style={{ padding: "4px 8px", borderRadius: "6px", border: "1px solid var(--border-subtle)", background: "var(--bg-card)", cursor: "pointer" }}
                >
                  +
                </button>
              </div>
              <div style={{ fontSize: "10px", color: "var(--color-text-muted)", marginBottom: "3px" }}>
                {isCustomQuotes ? "Call LTP (Manual ₹)" : "Call LTP (Market ₹)"}
              </div>
              <input
                type="number"
                step="0.05"
                min="0"
                value={callLtp || ""}
                placeholder="Enter Call LTP"
                onChange={(e) => {
                  setCallLtp(Math.max(0, Number(e.target.value) || 0));
                  setIsCustomQuotes(true);
                }}
                style={{
                  width: "100%",
                  padding: "5px 8px",
                  borderRadius: "6px",
                  border: "1px solid var(--border-subtle)",
                  background: "var(--bg-card)",
                  color: "var(--color-text-primary)",
                  fontSize: "12px",
                }}
              />
            </div>
          </div>

          <div style={{ padding: "10px", borderRadius: "8px", background: "rgba(239, 68, 68, 0.08)", border: "1px solid rgba(239, 68, 68, 0.3)", fontSize: "11px", lineHeight: 1.4 }}>
            <strong style={{ color: "var(--color-sell)" }}>Risk Warning:</strong> Max profit is capped at net premium ({hasValidPremiums ? fmtINR(maxProfit) : "—"}). Naked Short Strangles carry substantial downside risk, theoretically unlimited upside risk, ~{fmtINR(estMargin)} SPAN+Exposure margin, and compulsory NSE physical settlement at expiry (E-4 delivery margin).
          </div>

          <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "11px", color: "var(--color-text-secondary)", cursor: "pointer" }}>
            <input type="checkbox" checked={riskAck} onChange={(e) => setRiskAck(e.target.checked)} />
            <span>I understand this is a paper-trading strategy with unlimited upside risk.</span>
          </label>

          <button
            type="button"
            onClick={handleSavePaperTrade}
            style={{
              width: "100%",
              padding: "10px",
              borderRadius: "8px",
              border: "none",
              background: "var(--accent-ml)",
              color: "#ffffff",
              fontSize: "13px",
              fontWeight: "800",
              cursor: "pointer",
            }}
          >
            Save / Paper Trade Short Strangle
          </button>

          {paperFeedback && (
            <div style={{ fontSize: "11px", fontWeight: "700", color: paperFeedback.startsWith("Saved") ? "var(--color-buy)" : "var(--color-sell)" }}>
              {paperFeedback}
            </div>
          )}
        </div>
      </div>

      {/* Saved Paper Strategies List */}
      {savedStrategies.length > 0 && (
        <div className="glass-panel" style={{ padding: "clamp(12px, 3vw, 16px)", display: "flex", flexDirection: "column", gap: "8px" }}>
          <div style={{ fontSize: "13px", fontWeight: "800", color: "var(--color-text-primary)" }}>
            Saved Paper Strangle Strategies ({savedStrategies.length})
          </div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "11px", minWidth: "560px" }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--border-subtle)", color: "var(--color-text-muted)", textAlign: "left" }}>
                  <th style={{ padding: "6px 4px" }}>Stock</th>
                  <th style={{ padding: "6px 4px" }}>Outlook</th>
                  <th style={{ padding: "6px 4px" }}>Sell Put / Call</th>
                  <th style={{ padding: "6px 4px" }}>Expiry</th>
                  <th style={{ padding: "6px 4px" }}>Lots</th>
                  <th style={{ padding: "6px 4px", textAlign: "right" }}>Max Profit</th>
                  <th style={{ padding: "6px 4px", textAlign: "right" }}>Saved</th>
                </tr>
              </thead>
              <tbody>
                {savedStrategies.map((st) => (
                  <tr key={st.id} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                    <td style={{ padding: "6px 4px", fontWeight: "800" }}>{st.symbol}</td>
                    <td style={{ padding: "6px 4px", textTransform: "capitalize" }}>{st.outlook}</td>
                    <td style={{ padding: "6px 4px" }}>
                      ₹{st.putStrike} PE (@{st.putLtp}) / ₹{st.callStrike} CE (@{st.callLtp})
                    </td>
                    <td style={{ padding: "6px 4px" }}>{st.expiry}</td>
                    <td style={{ padding: "6px 4px" }}>{st.lots} ({st.lots * st.lotSize})</td>
                    <td style={{ padding: "6px 4px", textAlign: "right", fontWeight: "700", color: "var(--color-buy)" }}>
                      {fmtINR(st.maxProfit)}
                    </td>
                    <td style={{ padding: "6px 4px", textAlign: "right", color: "var(--color-text-muted)" }}>{st.savedAt}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
