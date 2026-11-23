"use client";

import React, { useState } from "react";
import { MarketStatus, PaperAccount, syncLiveData } from "../utils/api";

interface DashboardHeaderProps {
  status: MarketStatus | null;
  account?: PaperAccount | null;
  onRefresh: () => void;
  error?: string | null;
  activeUserName?: string;
}

export default function DashboardHeader({
  status,
  account,
  onRefresh,
  error,
  activeUserName,
}: DashboardHeaderProps) {
  const [syncing, setSyncing] = useState(false);

  const handleSyncLive = async () => {
    setSyncing(true);
    try {
      await syncLiveData();
      onRefresh();
    } catch (e) {
      console.error("Error triggering live sync:", e);
    } finally {
      setSyncing(false);
    }
  };

  const niftyIsPositive = (status?.nifty_change ?? 0) >= 0;
  const bankNiftyIsPositive = (status?.bank_nifty_change ?? 0) >= 0;

  const portfolioValue = account?.total_portfolio_value ?? 10000000;
  const availableCash = account?.available_cash ?? 10000000;
  const totalPnl = account?.total_pnl ?? 0;
  const totalPnlPct = account?.total_pnl_pct ?? 0;
  const pnlIsPositive = totalPnl >= 0;

  return (
    <header
      className="glass-panel"
      style={{
        padding: "clamp(10px, 2.5vw, 14px) clamp(12px, 3vw, 18px)",
        display: "flex",
        flexDirection: "column",
        gap: "10px",
      }}
    >
      {/* Top Bar: Clean Brand, Live Status & Sync Button */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "8px",
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
          <span
            style={{
              width: "10px",
              height: "10px",
              borderRadius: "50%",
              background: "var(--accent-ml)",
              flexShrink: 0,
            }}
          />
          <h1
            style={{
              fontSize: "clamp(15px, 4vw, 18px)",
              fontWeight: "800",
              color: "var(--color-text-primary)",
              margin: 0,
              letterSpacing: "-0.3px",
            }}
          >
            Vanguard Stocks
          </h1>

          {status && (
            <span
              style={{
                padding: "2px 8px",
                borderRadius: "12px",
                background: status.is_market_open ? "rgba(5, 150, 105, 0.1)" : "rgba(100, 116, 139, 0.1)",
                color: status.is_market_open ? "var(--color-buy)" : "var(--color-text-muted)",
                fontSize: "10px",
                fontWeight: "700",
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
              }}
            >
              <span
                style={{
                  width: "5px",
                  height: "5px",
                  borderRadius: "50%",
                  background: status.is_market_open ? "var(--color-buy)" : "#94a3b8",
                }}
              />
              {status.is_market_open ? "LIVE" : "CLOSED"}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          {activeUserName && (
            <span
              style={{
                fontSize: "11px",
                fontWeight: "600",
                color: "var(--color-text-muted)",
              }}
            >
              {activeUserName}
            </span>
          )}

          <button
            type="button"
            onClick={handleSyncLive}
            disabled={syncing}
            title="Refresh live market quotes"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              fontSize: "11px",
              fontWeight: "700",
              padding: "5px 10px",
              background: "var(--bg-main)",
              color: "var(--color-text-secondary)",
              border: "1px solid var(--border-subtle)",
              borderRadius: "6px",
              cursor: syncing ? "wait" : "pointer",
            }}
          >
            <span
              style={{
                display: "inline-block",
                transform: syncing ? "rotate(180deg)" : "none",
                transition: "transform 0.4s ease",
              }}
            >
              ↻
            </span>
            <span>{syncing ? "Syncing..." : "Refresh"}</span>
          </button>
        </div>
      </div>

      {error && !status && (
        <div style={{ fontSize: "12px", color: "var(--color-sell)", display: "flex", alignItems: "center", gap: "8px" }}>
          <span>⚠️ {error}</span>
          <button
            type="button"
            onClick={onRefresh}
            style={{
              fontSize: "11px",
              padding: "3px 8px",
              borderRadius: "4px",
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-card)",
              cursor: "pointer",
            }}
          >
            Retry
          </button>
        </div>
      )}

      {/* Clean Summary Grid: NIFTY 50, BANK NIFTY, Portfolio Value, Available Cash, Total P&L */}
      <div className="dashboard-summary-grid">
        {/* NIFTY 50 */}
        <div className="summary-metric-box">
          <div className="summary-metric-label">NIFTY 50</div>
          <div className="summary-metric-value">
            {status
              ? status.nifty_close.toLocaleString("en-IN", { minimumFractionDigits: 1, maximumFractionDigits: 1 })
              : "—"}
          </div>
          {status && (
            <div
              className="summary-metric-sub"
              style={{ color: niftyIsPositive ? "var(--color-buy)" : "var(--color-sell)" }}
            >
              {status.nifty_change_abs !== undefined
                ? `${status.nifty_change_abs >= 0 ? "+" : ""}${status.nifty_change_abs.toFixed(1)} `
                : ""}
              ({niftyIsPositive ? "+" : ""}
              {status.nifty_change.toFixed(2)}%)
            </div>
          )}
        </div>

        {/* BANK NIFTY */}
        <div className="summary-metric-box">
          <div className="summary-metric-label">BANK NIFTY</div>
          <div className="summary-metric-value">
            {status?.bank_nifty_close !== undefined
              ? status.bank_nifty_close.toLocaleString("en-IN", { minimumFractionDigits: 1, maximumFractionDigits: 1 })
              : "—"}
          </div>
          {status?.bank_nifty_close !== undefined && (
            <div
              className="summary-metric-sub"
              style={{ color: bankNiftyIsPositive ? "var(--color-buy)" : "var(--color-sell)" }}
            >
              {status.bank_nifty_change_abs !== undefined
                ? `${status.bank_nifty_change_abs >= 0 ? "+" : ""}${status.bank_nifty_change_abs.toFixed(1)} `
                : ""}
              ({bankNiftyIsPositive ? "+" : ""}
              {(status.bank_nifty_change ?? 0).toFixed(2)}%)
            </div>
          )}
        </div>

        {/* Portfolio Value */}
        <div className="summary-metric-box">
          <div className="summary-metric-label">Portfolio Value</div>
          <div className="summary-metric-value">
            ₹{portfolioValue.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
          </div>
          <div className="summary-metric-sub" style={{ color: "var(--color-text-muted)" }}>
            Total Equity
          </div>
        </div>

        {/* Available Cash */}
        <div className="summary-metric-box">
          <div className="summary-metric-label">Available Cash</div>
          <div className="summary-metric-value">
            ₹{availableCash.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
          </div>
          <div className="summary-metric-sub" style={{ color: "var(--color-text-muted)" }}>
            Virtual Balance
          </div>
        </div>

        {/* Total P&L */}
        <div className="summary-metric-box summary-metric-pnl">
          <div className="summary-metric-label">Total P&amp;L</div>
          <div
            className="summary-metric-value"
            style={{ color: pnlIsPositive ? "var(--color-buy)" : "var(--color-sell)" }}
          >
            {pnlIsPositive ? "+₹" : "-₹"}
            {Math.abs(totalPnl).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div
            className="summary-metric-sub"
            style={{ color: pnlIsPositive ? "var(--color-buy)" : "var(--color-sell)" }}
          >
            {pnlIsPositive ? "+" : ""}
            {totalPnlPct.toFixed(2)}%
          </div>
        </div>
      </div>
    </header>
  );
}
