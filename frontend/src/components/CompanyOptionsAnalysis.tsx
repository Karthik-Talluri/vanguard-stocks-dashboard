"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { OptionContractReference } from "../utils/api";
import {
  bsm,
  bsmPayoffAt,
  buildStrategyLegs,
  calculateNseCharges,
  expiryPayoffAt,
  getStrikeStep,
  normCdf,
  NSE_RISK_FREE_RATE,
  OptionLeg,
  OptionStrategyType,
  roundToStrikeStep,
} from "../utils/optionsMath";

interface CompanyOptionsAnalysisProps {
  company: OptionContractReference;
  allCompanies: OptionContractReference[];
  availableExpiries: {
    series: string;
    expiry_date: string;
    expiry_formatted: string;
    days_to_expiry: number;
  }[];
  selectedExpiry: string;
  onChangeExpiry: (expiryDate: string) => void;
  onSelectCompany: (company: OptionContractReference) => void;
  onBack: () => void;
  lastUpdatedFormatted: string;
  dataSource: string;
}

const fmtINR = (val: number) => {
  const sign = val < 0 ? "-" : "";
  return `${sign}₹${Math.abs(Math.round(val)).toLocaleString("en-IN")}`;
};

export default function CompanyOptionsAnalysis({
  company,
  allCompanies,
  availableExpiries,
  selectedExpiry,
  onChangeExpiry,
  onSelectCompany,
  onBack,
  lastUpdatedFormatted,
  dataSource,
}: CompanyOptionsAnalysisProps) {
  const spot = company.spot_price;
  const step = getStrikeStep(spot);
  const defaultAtm = roundToStrikeStep(spot, step);
  const expiryInfo =
    availableExpiries.find((e) => e.expiry_date === selectedExpiry) || availableExpiries[0];
  const baseDte = Math.max(1, expiryInfo?.days_to_expiry ?? 30);

  const [strategy, setStrategy] = useState<OptionStrategyType>("iron_butterfly");
  const [lots, setLots] = useState<number>(1);
  const [atmStrike, setAtmStrike] = useState<number>(defaultAtm);
  const [ivPct, setIvPct] = useState<number>(company.hv20 ? Math.max(12, Math.round(company.hv20)) : 22);
  const [simDte, setSimDte] = useState<number>(Math.max(1, Math.round(baseDte * 0.6)));
  const [ivShift, setIvShift] = useState<number>(0);
  const [customMovePct, setCustomMovePct] = useState<string>("2.5");
  const [legs, setLegs] = useState<OptionLeg[]>(() =>
    buildStrategyLegs("iron_butterfly", spot, defaultAtm, baseDte, company.hv20 || 22)
  );
  const [hasUserEdits, setHasUserEdits] = useState<boolean>(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Re-initialize model defaults when company changes
  useEffect(() => {
    const newStep = getStrikeStep(company.spot_price);
    const newAtm = roundToStrikeStep(company.spot_price, newStep);
    const newIv = company.hv20 ? Math.max(12, Math.round(company.hv20)) : 22;
    setAtmStrike(newAtm);
    setIvPct(newIv);
    setSimDte(Math.max(1, Math.round(baseDte * 0.6)));
    setIvShift(0);
    setLegs(buildStrategyLegs(strategy, company.spot_price, newAtm, baseDte, newIv));
    setHasUserEdits(false);
  }, [company.ticker, company.spot_price, company.hv20, baseDte, strategy]);

  const rebuildFromModel = (
    nextStrat = strategy,
    nextAtm = atmStrike,
    nextDte = baseDte,
    nextIv = ivPct
  ) => {
    setLegs(buildStrategyLegs(nextStrat, spot, nextAtm, nextDte, nextIv));
    setHasUserEdits(false);
  };

  const qty = company.lot_size * Math.max(1, lots);
  const charges = useMemo(() => calculateNseCharges(legs, qty), [legs, qty]);

  const summary = useMemo(() => {
    const grossSell = legs
      .filter((l) => l.action === "SELL")
      .reduce((acc, l) => acc + l.ltp, 0);
    const grossBuy = legs
      .filter((l) => l.action === "BUY")
      .reduce((acc, l) => acc + l.ltp, 0);
    const netPerShare = grossSell - grossBuy; // positive = net credit, negative = net debit

    // Scan dense expiry grid for exact max profit, max loss, and breakevens
    const minScan = Math.max(1, spot * 0.6);
    const maxScan = spot * 1.4;
    const steps = 400;
    let maxProfit = -Infinity;
    let minPayoff = Infinity;
    const bePoints: number[] = [];
    let prevY: number | null = null;
    let prevX: number | null = null;

    for (let i = 0; i <= steps; i++) {
      const px = minScan + (i / steps) * (maxScan - minScan);
      const y = expiryPayoffAt(px, legs, qty, charges);
      if (y > maxProfit) maxProfit = y;
      if (y < minPayoff) minPayoff = y;
      if (prevY !== null && prevX !== null && ((prevY < 0 && y >= 0) || (prevY >= 0 && y < 0))) {
        const frac = Math.abs(prevY) / (Math.abs(prevY) + Math.abs(y) || 1);
        bePoints.push(prevX + frac * (px - prevX));
      }
      prevY = y;
      prevX = px;
    }

    const netSellCount = legs.filter((l) => l.action === "SELL").length;
    const netBuyCount = legs.filter((l) => l.action === "BUY").length;
    const isUnlimitedUpside =
      legs.filter((l) => l.type === "C" && l.action === "SELL").length >
      legs.filter((l) => l.type === "C" && l.action === "BUY").length;
    const isUnlimitedProfit =
      legs.filter((l) => l.type === "C" && l.action === "BUY").length >
      legs.filter((l) => l.type === "C" && l.action === "SELL").length;

    const lowerBe = bePoints.length > 0 ? bePoints[0] : null;
    const upperBe = bePoints.length > 1 ? bePoints[bePoints.length - 1] : null;

    const T_full = Math.max(1, baseDte) / 365;
    const sigmaModel = Math.max(0.05, (ivPct + ivShift) / 100);
    const T_sim = Math.max(1, simDte) / 365;
    const projNow = bsmPayoffAt(spot, legs, qty, T_sim, sigmaModel, charges);

    // Probability of Profit (BSM log-normal)
    let popPct: number | null = null;
    if (lowerBe && upperBe && upperBe > lowerBe) {
      const zU = Math.log(upperBe / spot) / (Math.max(0.05, ivPct / 100) * Math.sqrt(T_full));
      const zL = Math.log(lowerBe / spot) / (Math.max(0.05, ivPct / 100) * Math.sqrt(T_full));
      const pBetween = (normCdf(zU) - normCdf(zL)) * 100;
      popPct = netSellCount >= netBuyCount ? pBetween : 100 - pBetween;
      popPct = Math.max(1, Math.min(99, popPct));
    }

    const maxLossVal = isUnlimitedUpside ? Infinity : Math.abs(Math.min(0, minPayoff));
    const estMargin =
      netSellCount === 0
        ? Math.round(grossBuy * qty + charges)
        : isUnlimitedUpside
          ? Math.round(spot * qty * 0.21)
          : Math.round(Math.max(maxLossVal * 1.15, spot * qty * 0.075));

    const romPct =
      estMargin > 0 && !isUnlimitedProfit ? (maxProfit / estMargin) * 100 : null;

    return {
      grossSell,
      grossBuy,
      netPerShare,
      maxProfit,
      isUnlimitedProfit,
      maxLossVal,
      isUnlimitedUpside,
      lowerBe,
      upperBe,
      projPnl: projNow.pnl,
      popPct,
      estMargin,
      romPct,
      sd1: spot * (Math.max(0.05, ivPct / 100)) * Math.sqrt(T_full),
      T_sim,
      sigmaModel,
    };
  }, [legs, qty, charges, spot, baseDte, ivPct, ivShift, simDte]);

  // Draw interactive Payoff Chart
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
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

      const padL = 66;
      const padR = 18;
      const padT = 22;
      const padB = 30;
      const pw = W - padL - padR;
      const ph = H - padT - padB;

      const span = Math.max(summary.sd1 * 2.3, spot * 0.14);
      const minX = Math.max(1, spot - span);
      const maxX = spot + span;
      const N = 120;
      const xs: number[] = [];
      const expYs: number[] = [];
      const bsmYs: number[] = [];
      let minY = 0;
      let maxY = 0;

      for (let i = 0; i <= N; i++) {
        const px = minX + (i / N) * (maxX - minX);
        const ey = expiryPayoffAt(px, legs, qty, charges);
        const by = bsmPayoffAt(px, legs, qty, summary.T_sim, summary.sigmaModel, charges).pnl;
        xs.push(px);
        expYs.push(ey);
        bsmYs.push(by);
        minY = Math.min(minY, ey, by);
        maxY = Math.max(maxY, ey, by);
      }
      const padY = Math.max(1500, (maxY - minY) * 0.14);
      minY -= padY;
      maxY += padY;

      const xToPx = (x: number) => padL + ((x - minX) / (maxX - minX)) * pw;
      const yToPx = (y: number) => padT + ((maxY - y) / (maxY - minY)) * ph;
      const zeroY = yToPx(0);

      // 1-SD band
      ctx.fillStyle = "rgba(79, 70, 229, 0.08)";
      const x1L = Math.max(padL, xToPx(spot - summary.sd1));
      const x1R = Math.min(W - padR, xToPx(spot + summary.sd1));
      ctx.fillRect(x1L, padT, Math.max(0, x1R - x1L), ph);

      // Zero axis
      ctx.strokeStyle = cBorder;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, zeroY);
      ctx.lineTo(W - padR, zeroY);
      ctx.stroke();

      // Profit / Loss shading under Expiry curve
      for (let i = 0; i < N; i++) {
        const x1 = xToPx(xs[i]);
        const x2 = xToPx(xs[i + 1]);
        const y1 = yToPx(expYs[i]);
        const y2 = yToPx(expYs[i + 1]);
        ctx.fillStyle = expYs[i] + expYs[i + 1] >= 0 ? "rgba(16, 185, 129, 0.16)" : "rgba(239, 68, 68, 0.16)";
        ctx.beginPath();
        ctx.moveTo(x1, zeroY);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x2, zeroY);
        ctx.closePath();
        ctx.fill();
      }

      // Expiry Curve (Solid)
      ctx.strokeStyle = cBuy;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      xs.forEach((x, i) => {
        const px = xToPx(x);
        const py = yToPx(expYs[i]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      // Pre-Expiry BSM Curve (Dashed)
      ctx.strokeStyle = cAccent;
      ctx.lineWidth = 1.8;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      xs.forEach((x, i) => {
        const px = xToPx(x);
        const py = yToPx(bsmYs[i]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.setLineDash([]);

      // Vertical markers
      const drawVLine = (val: number | null, color: string, label: string) => {
        if (val === null || val < minX || val > maxX) return;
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
        ctx.fillText(label, px, padT + 11);
      };

      drawVLine(spot, cFg, `Spot ${Math.round(spot)}`);
      drawVLine(summary.lowerBe, cSell, `LBE ${Math.round(summary.lowerBe || 0)}`);
      drawVLine(summary.upperBe, cSell, `UBE ${Math.round(summary.upperBe || 0)}`);

      // Y-axis labels
      ctx.fillStyle = cMuted;
      ctx.font = "10px monospace";
      ctx.textAlign = "right";
      [minY, 0, maxY].forEach((yv) => {
        ctx.fillText(fmtINR(yv), padL - 6, yToPx(yv) + 3);
      });

      // X-axis labels
      ctx.textAlign = "center";
      for (let k = 0; k <= 4; k++) {
        const xv = minX + (k / 4) * (maxX - minX);
        ctx.fillText(`₹${Math.round(xv)}`, xToPx(xv), H - 8);
      }
    };

    draw();
    window.addEventListener("resize", draw);
    return () => window.removeEventListener("resize", draw);
  }, [legs, qty, charges, spot, summary]);

  const simMoves = useMemo(() => {
    const base = [-3, -2, -1.5, -1, -0.5, 0.5, 1, 1.5, 2, 3];
    const custom = parseFloat(customMovePct);
    if (!isNaN(custom) && custom !== 0 && !base.includes(custom)) {
      base.push(custom);
      base.sort((a, b) => a - b);
    }
    return base;
  }, [customMovePct]);

  const updateLeg = (idx: number, patch: Partial<OptionLeg>) => {
    setLegs((prev) =>
      prev.map((l, i) => (i === idx ? { ...l, ...patch, isUserEdited: true } : l))
    );
    setHasUserEdits(true);
  };

  const capitalLevels = [50000, 100000, 200000, 500000, 1000000];
  const margin1Lot = summary.estMargin / Math.max(1, lots);
  const loss1Lot = summary.isUnlimitedUpside
    ? Infinity
    : summary.maxLossVal / Math.max(1, lots);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      {/* Top Bar: Back + Company Switcher + Provenance */}
      <div className="glass-panel" style={{ padding: "clamp(12px, 3vw, 16px)", display: "flex", flexDirection: "column", gap: "12px" }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={onBack}
              style={{
                padding: "6px 12px",
                borderRadius: "8px",
                border: "1px solid var(--border-subtle)",
                background: "var(--bg-main)",
                color: "var(--color-text-primary)",
                fontSize: "12px",
                fontWeight: "700",
                cursor: "pointer",
              }}
            >
              ← Back to Options List
            </button>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <h2 style={{ margin: 0, fontSize: "17px", fontWeight: "800", color: "var(--color-text-primary)" }}>
                  {company.company_name} ({company.symbol})
                </h2>
                <span
                  style={{
                    fontSize: "10px",
                    fontWeight: "700",
                    padding: "2px 8px",
                    borderRadius: "6px",
                    background: hasUserEdits ? "rgba(16, 185, 129, 0.12)" : "rgba(245, 158, 11, 0.14)",
                    color: hasUserEdits ? "var(--color-buy)" : "#d97706",
                  }}
                >
                  {hasUserEdits ? "USER-ENTERED / CUSTOM QUOTES" : "MODEL ESTIMATE (BSM FROM HV20)"}
                </span>
              </div>
              <div style={{ fontSize: "11px", color: "var(--color-text-muted)", marginTop: "2px" }}>
                Spot: <strong style={{ color: "var(--color-text-primary)" }}>₹{spot.toLocaleString("en-IN")}</strong> (
                <span style={{ color: company.change_pct >= 0 ? "var(--color-buy)" : "var(--color-sell)" }}>
                  {company.change_pct >= 0 ? "+" : ""}
                  {company.change_pct.toFixed(2)}%
                </span>
                ) &middot; Lot Size: <strong>{company.lot_size}</strong> &middot; HV20:{" "}
                <strong>{company.hv20 !== null ? `${company.hv20.toFixed(1)}%` : "N/A"}</strong>
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <select
              aria-label="Switch Company"
              value={company.ticker}
              onChange={(e) => {
                const found = allCompanies.find((c) => c.ticker === e.target.value);
                if (found) onSelectCompany(found);
              }}
              style={{
                padding: "7px 10px",
                borderRadius: "8px",
                border: "1px solid var(--border-subtle)",
                background: "var(--bg-main)",
                color: "var(--color-text-primary)",
                fontSize: "12px",
                fontWeight: "600",
              }}
            >
              {allCompanies.map((c) => (
                <option key={c.ticker} value={c.ticker}>
                  {c.symbol} — {c.company_name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Strategy & Contract Controls */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))",
            gap: "8px",
            paddingTop: "8px",
            borderTop: "1px solid var(--border-subtle)",
          }}
        >
          <div>
            <div style={{ fontSize: "10px", color: "var(--color-text-muted)", marginBottom: "3px" }}>Strategy</div>
            <select
              value={strategy}
              onChange={(e) => {
                const s = e.target.value as OptionStrategyType;
                setStrategy(s);
                rebuildFromModel(s, atmStrike, baseDte, ivPct);
              }}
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
              <option value="iron_butterfly">Hedged Short Straddle (Iron Butterfly)</option>
              <option value="short_straddle">Short Straddle (Naked)</option>
              <option value="long_straddle">Long Straddle</option>
              <option value="iron_condor">Iron Condor</option>
            </select>
          </div>

          <div>
            <div style={{ fontSize: "10px", color: "var(--color-text-muted)", marginBottom: "3px" }}>Expiry Date</div>
            <select
              value={selectedExpiry}
              onChange={(e) => onChangeExpiry(e.target.value)}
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
              {availableExpiries.map((exp) => (
                <option key={exp.expiry_date} value={exp.expiry_date}>
                  {exp.expiry_formatted} ({exp.days_to_expiry}d)
                </option>
              ))}
            </select>
          </div>

          <div>
            <div style={{ fontSize: "10px", color: "var(--color-text-muted)", marginBottom: "3px" }}>ATM Strike (₹)</div>
            <input
              type="number"
              step={step}
              value={atmStrike}
              onChange={(e) => {
                const val = Math.max(step, Number(e.target.value) || defaultAtm);
                setAtmStrike(val);
                rebuildFromModel(strategy, val, baseDte, ivPct);
              }}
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

          <div>
            <div style={{ fontSize: "10px", color: "var(--color-text-muted)", marginBottom: "3px" }}>
              Lots (1 Lot = {company.lot_size})
            </div>
            <input
              type="number"
              min={1}
              max={100}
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

          <div>
            <div style={{ fontSize: "10px", color: "var(--color-text-muted)", marginBottom: "3px" }}>Model IV (%)</div>
            <input
              type="number"
              min={5}
              max={150}
              value={ivPct}
              onChange={(e) => {
                const v = Math.max(5, Number(e.target.value) || 20);
                setIvPct(v);
                rebuildFromModel(strategy, atmStrike, baseDte, v);
              }}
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

        {/* 8 Summary Cards */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
            gap: "8px",
          }}
        >
          <div style={{ padding: "9px 10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>Max Profit</div>
            <div style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-buy)" }}>
              {summary.isUnlimitedProfit ? "Unlimited" : fmtINR(summary.maxProfit)}
            </div>
          </div>
          <div style={{ padding: "9px 10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>Max Loss</div>
            <div style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-sell)" }}>
              {summary.isUnlimitedUpside ? "Unlimited (Upside)" : fmtINR(-summary.maxLossVal)}
            </div>
          </div>
          <div style={{ padding: "9px 10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>Projected P&amp;L (BSM)</div>
            <div style={{ fontSize: "14px", fontWeight: "800", color: summary.projPnl >= 0 ? "var(--color-buy)" : "var(--color-sell)" }}>
              {fmtINR(summary.projPnl)}
            </div>
          </div>
          <div style={{ padding: "9px 10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>Lower Breakeven</div>
            <div style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-text-primary)" }}>
              {summary.lowerBe ? `₹${summary.lowerBe.toFixed(1)}` : "—"}
            </div>
          </div>
          <div style={{ padding: "9px 10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>Upper Breakeven</div>
            <div style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-text-primary)" }}>
              {summary.upperBe ? `₹${summary.upperBe.toFixed(1)}` : "—"}
            </div>
          </div>
          <div style={{ padding: "9px 10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>PoP (Model Est.)</div>
            <div style={{ fontSize: "14px", fontWeight: "800", color: "var(--accent-ml)" }}>
              {summary.popPct !== null ? `${summary.popPct.toFixed(1)}%` : "—"}
            </div>
          </div>
          <div style={{ padding: "9px 10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>Est. Margin Req</div>
            <div style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-text-primary)" }}>
              {fmtINR(summary.estMargin)}
            </div>
          </div>
          <div style={{ padding: "9px 10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>Est. RoM</div>
            <div style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-buy)" }}>
              {summary.romPct !== null ? `${summary.romPct.toFixed(2)}%` : "Unlimited"}
            </div>
          </div>
        </div>
      </div>

      {/* Payoff Chart + Editable Trade Execution Panel */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(310px, 1fr))", gap: "14px" }}>
        {/* Payoff Chart */}
        <div className="glass-panel" style={{ padding: "clamp(12px, 3vw, 16px)", display: "flex", flexDirection: "column", gap: "10px" }}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
            <div>
              <div style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-text-primary)" }}>
                Interactive Payoff Graph
              </div>
              <div style={{ fontSize: "11px", color: "var(--color-text-muted)" }}>
                Solid = Expiry Payoff &middot; Dashed = Theoretical BSM Pre-Expiry ({simDte}d)
              </div>
            </div>
            <div style={{ display: "flex", gap: "12px", fontSize: "11px", color: "var(--color-text-muted)", flexWrap: "wrap" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "5px" }}>
                DTE: <strong>{simDte}d</strong>
                <input
                  type="range"
                  min={1}
                  max={Math.max(5, baseDte)}
                  value={simDte}
                  onChange={(e) => setSimDte(parseInt(e.target.value, 10))}
                />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "5px" }}>
                IV Shift: <strong>{ivShift >= 0 ? `+${ivShift}` : ivShift}%</strong>
                <input
                  type="range"
                  min={-10}
                  max={15}
                  value={ivShift}
                  onChange={(e) => setIvShift(parseInt(e.target.value, 10))}
                />
              </label>
            </div>
          </div>

          <div style={{ width: "100%", height: "290px", position: "relative" }}>
            <canvas ref={canvasRef} style={{ width: "100%", height: "100%", display: "block" }} />
          </div>

          <div style={{ fontSize: "11px", color: "var(--color-text-muted)", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "6px" }}>
            <span>±1 SD Range: ₹{Math.round(spot - summary.sd1)} – ₹{Math.round(spot + summary.sd1)}</span>
            <span>Source: {dataSource} &middot; {lastUpdatedFormatted}</span>
          </div>
        </div>

        {/* Trade Execution Panel */}
        <div className="glass-panel" style={{ padding: "clamp(12px, 3vw, 16px)", display: "flex", flexDirection: "column", justifyContent: "space-between", gap: "10px" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-text-primary)" }}>
                Trade Execution Panel (Editable Legs)
              </div>
              <button
                type="button"
                onClick={() => rebuildFromModel()}
                style={{
                  padding: "4px 9px",
                  borderRadius: "6px",
                  border: "1px solid var(--border-subtle)",
                  background: "var(--bg-main)",
                  color: "var(--color-text-secondary)",
                  fontSize: "11px",
                  fontWeight: "700",
                  cursor: "pointer",
                }}
              >
                Reset Model
              </button>
            </div>

            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid var(--border-subtle)", color: "var(--color-text-muted)", textAlign: "left" }}>
                    <th style={{ padding: "6px 4px" }}>Leg</th>
                    <th style={{ padding: "6px 4px" }}>Side</th>
                    <th style={{ padding: "6px 4px" }}>Strike</th>
                    <th style={{ padding: "6px 4px" }}>LTP (₹)</th>
                    <th style={{ padding: "6px 4px", textAlign: "right" }}>Qty</th>
                  </tr>
                </thead>
                <tbody>
                  {legs.map((l, idx) => (
                    <tr key={l.id} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                      <td style={{ padding: "6px 4px", fontWeight: "700" }}>{l.label}</td>
                      <td style={{ padding: "6px 4px" }}>
                        <button
                          type="button"
                          onClick={() => updateLeg(idx, { action: l.action === "SELL" ? "BUY" : "SELL" })}
                          style={{
                            padding: "2px 7px",
                            borderRadius: "5px",
                            border: "none",
                            fontSize: "10px",
                            fontWeight: "800",
                            cursor: "pointer",
                            background: l.action === "SELL" ? "rgba(239, 68, 68, 0.14)" : "rgba(16, 185, 129, 0.14)",
                            color: l.action === "SELL" ? "var(--color-sell)" : "var(--color-buy)",
                          }}
                        >
                          {l.action}
                        </button>
                      </td>
                      <td style={{ padding: "6px 4px" }}>
                        <input
                          type="number"
                          step={step}
                          value={l.strike}
                          onChange={(e) => updateLeg(idx, { strike: Math.max(step, Number(e.target.value) || l.strike) })}
                          style={{
                            width: "70px",
                            padding: "4px 6px",
                            borderRadius: "6px",
                            border: "1px solid var(--border-subtle)",
                            background: "var(--bg-main)",
                            color: "var(--color-text-primary)",
                            fontSize: "12px",
                          }}
                        />
                      </td>
                      <td style={{ padding: "6px 4px" }}>
                        <input
                          type="number"
                          step="0.05"
                          min="0.05"
                          value={l.ltp}
                          onChange={(e) => updateLeg(idx, { ltp: Math.max(0.05, Number(e.target.value) || 0.05) })}
                          style={{
                            width: "72px",
                            padding: "4px 6px",
                            borderRadius: "6px",
                            border: "1px solid var(--border-subtle)",
                            background: "var(--bg-main)",
                            color: "var(--color-text-primary)",
                            fontSize: "12px",
                          }}
                        />
                      </td>
                      <td style={{ padding: "6px 4px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{qty}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div style={{ padding: "10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)", fontSize: "12px", display: "flex", flexDirection: "column", gap: "4px" }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span style={{ color: "var(--color-text-muted)" }}>Gross Premium Received</span>
              <strong>₹{summary.grossSell.toFixed(2)} / sh</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span style={{ color: "var(--color-text-muted)" }}>Hedge / Long Cost</span>
              <strong>₹{summary.grossBuy.toFixed(2)} / sh</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span style={{ color: "var(--color-text-muted)" }}>Net {summary.netPerShare >= 0 ? "Credit" : "Debit"}</span>
              <strong style={{ color: summary.netPerShare >= 0 ? "var(--color-buy)" : "var(--color-sell)" }}>
                ₹{Math.abs(summary.netPerShare).toFixed(2)} / sh ({fmtINR(summary.netPerShare * qty)})
              </strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span style={{ color: "var(--color-text-muted)" }}>Est. Charges (STT + Brok + GST)</span>
              <strong style={{ color: "#d97706" }}>{fmtINR(charges)}</strong>
            </div>
          </div>
        </div>
      </div>

      {/* Movement Simulator + Capital & Position Sizing */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(310px, 1fr))", gap: "14px" }}>
        {/* Stock Movement Simulator */}
        <div className="glass-panel" style={{ padding: "clamp(12px, 3vw, 16px)", display: "flex", flexDirection: "column", gap: "10px" }}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
            <div>
              <div style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-text-primary)" }}>
                Stock Movement Simulator (BSM)
              </div>
              <div style={{ fontSize: "11px", color: "var(--color-text-muted)" }}>
                At {simDte} DTE, IV {(ivPct + ivShift).toFixed(1)}%, r = 6.5%
              </div>
            </div>
            <label style={{ fontSize: "11px", color: "var(--color-text-muted)", display: "flex", alignItems: "center", gap: "6px" }}>
              Custom %:
              <input
                type="number"
                step="0.5"
                value={customMovePct}
                onChange={(e) => setCustomMovePct(e.target.value)}
                style={{
                  width: "60px",
                  padding: "4px 6px",
                  borderRadius: "6px",
                  border: "1px solid var(--border-subtle)",
                  background: "var(--bg-main)",
                  color: "var(--color-text-primary)",
                  fontSize: "11px",
                }}
              />
            </label>
          </div>

          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "11px", fontVariantNumeric: "tabular-nums" }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--border-subtle)", color: "var(--color-text-muted)", textAlign: "right" }}>
                  <th style={{ padding: "6px 4px", textAlign: "left" }}>Move</th>
                  <th style={{ padding: "6px 4px" }}>Spot</th>
                  <th style={{ padding: "6px 4px" }}>Est. P&amp;L</th>
                  <th style={{ padding: "6px 4px" }}>Net Δ</th>
                  <th style={{ padding: "6px 4px" }}>Gamma</th>
                  <th style={{ padding: "6px 4px" }}>Theta/d</th>
                  <th style={{ padding: "6px 4px" }}>Vega</th>
                </tr>
              </thead>
              <tbody>
                {simMoves.map((m) => {
                  const newS = spot * (1 + m / 100);
                  const res = bsmPayoffAt(newS, legs, qty, summary.T_sim, summary.sigmaModel, charges);
                  return (
                    <tr key={m} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                      <td style={{ padding: "5px 4px", textAlign: "left", fontWeight: "700", color: m >= 0 ? "var(--color-buy)" : "var(--color-sell)" }}>
                        {m > 0 ? `+${m}%` : `${m}%`}
                      </td>
                      <td style={{ padding: "5px 4px", textAlign: "right" }}>₹{newS.toFixed(1)}</td>
                      <td style={{ padding: "5px 4px", textAlign: "right", fontWeight: "700", color: res.pnl >= 0 ? "var(--color-buy)" : "var(--color-sell)" }}>
                        {fmtINR(res.pnl)}
                      </td>
                      <td style={{ padding: "5px 4px", textAlign: "right" }}>{res.delta.toFixed(0)}</td>
                      <td style={{ padding: "5px 4px", textAlign: "right" }}>{res.gamma.toFixed(2)}</td>
                      <td style={{ padding: "5px 4px", textAlign: "right", color: res.theta >= 0 ? "var(--color-buy)" : "var(--color-sell)" }}>
                        {res.theta >= 0 ? `+${Math.round(res.theta)}` : Math.round(res.theta)}
                      </td>
                      <td style={{ padding: "5px 4px", textAlign: "right" }}>{Math.round(res.vega)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Capital & Position Sizing */}
        <div className="glass-panel" style={{ padding: "clamp(12px, 3vw, 16px)", display: "flex", flexDirection: "column", gap: "10px" }}>
          <div>
            <div style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-text-primary)" }}>
              Capital &amp; Position Sizing (2% Max Risk Ceiling)
            </div>
            <div style={{ fontSize: "11px", color: "var(--color-text-muted)" }}>
              For {company.symbol} (Lot {company.lot_size}) &middot; Naked short options skipped on risk ceiling.
            </div>
          </div>

          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "11px", fontVariantNumeric: "tabular-nums" }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--border-subtle)", color: "var(--color-text-muted)", textAlign: "right" }}>
                  <th style={{ padding: "6px 4px", textAlign: "left" }}>Capital</th>
                  <th style={{ padding: "6px 4px" }}>Lots</th>
                  <th style={{ padding: "6px 4px" }}>Est. Margin</th>
                  <th style={{ padding: "6px 4px" }}>Max Loss</th>
                  <th style={{ padding: "6px 4px" }}>Risk %</th>
                  <th style={{ padding: "6px 4px" }}>Reserve</th>
                </tr>
              </thead>
              <tbody>
                {capitalLevels.map((cap) => {
                  const maxRisk = cap * 0.02;
                  let affLots = Math.floor(cap / Math.max(1, margin1Lot));
                  if (summary.isUnlimitedUpside) {
                    affLots = 0;
                  } else if (loss1Lot > 0 && isFinite(loss1Lot)) {
                    affLots = Math.min(affLots, Math.floor(maxRisk / loss1Lot));
                  }
                  const usedMargin = affLots * margin1Lot;
                  const maxLossCap = affLots * (isFinite(loss1Lot) ? loss1Lot : 0);
                  const riskPct = (maxLossCap / cap) * 100;
                  return (
                    <tr key={cap} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                      <td style={{ padding: "6px 4px", textAlign: "left", fontWeight: "700" }}>{fmtINR(cap)}</td>
                      <td style={{ padding: "6px 4px", textAlign: "right", fontWeight: "800", color: affLots === 0 ? "var(--color-sell)" : "var(--color-buy)" }}>
                        {affLots === 0 ? "0 (Skip)" : affLots}
                      </td>
                      <td style={{ padding: "6px 4px", textAlign: "right" }}>{fmtINR(usedMargin)}</td>
                      <td style={{ padding: "6px 4px", textAlign: "right", color: "var(--color-sell)" }}>
                        {summary.isUnlimitedUpside ? "Unlimited" : fmtINR(maxLossCap)}
                      </td>
                      <td style={{ padding: "6px 4px", textAlign: "right" }}>
                        {summary.isUnlimitedUpside ? "—" : `${riskPct.toFixed(1)}%`}
                      </td>
                      <td style={{ padding: "6px 4px", textAlign: "right", color: "var(--color-text-muted)" }}>
                        {fmtINR(cap - usedMargin)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

