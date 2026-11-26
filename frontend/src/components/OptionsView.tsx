"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  fetchShortStraddleOpportunities,
  ShortStraddleOpportunity,
  ShortStraddleScanResponse,
  OptionContractReference,
} from "../utils/api";
import CompanyOptionsAnalysis from "./CompanyOptionsAnalysis";

export default function OptionsView() {
  const [data, setData] = useState<ShortStraddleScanResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selectedExpiry, setSelectedExpiry] = useState<string>("");
  const [minIv, setMinIv] = useState<string>("");
  const [minPremium, setMinPremium] = useState<string>("");
  const [minOi, setMinOi] = useState<string>("");

  // Details modal & Company-specific Analysis View
  const [detailOpp, setDetailOpp] = useState<ShortStraddleOpportunity | null>(null);
  const [selectedCompanyTicker, setSelectedCompanyTicker] = useState<string | null>(null);

  // Research / Paper Short Straddle Calculator (when entering live quotes manually)
  const [calcTicker, setCalcTicker] = useState<string>("CIPLA");
  const [calcStrike, setCalcStrike] = useState<string>("");
  const [calcCeLtp, setCalcCeLtp] = useState<string>("");
  const [calcPeLtp, setCalcPeLtp] = useState<string>("");

  const loadData = async (expiry?: string, forceRefresh = false) => {
    if (forceRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await fetchShortStraddleOpportunities(expiry || undefined, forceRefresh);
      setData(res);
      if (!expiry && res.selected_expiry) {
        setSelectedExpiry(res.selected_expiry);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load Nifty 50 options data.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleExpiryChange = (newExpiry: string) => {
    setSelectedExpiry(newExpiry);
    loadData(newExpiry, false);
  };

  const filteredOpportunities = useMemo(() => {
    if (!data?.opportunities) return [];
    const q = searchQuery.trim().toUpperCase();
    const ivMin = parseFloat(minIv) || 0;
    const premMin = parseFloat(minPremium) || 0;
    const oiMin = parseInt(minOi, 10) || 0;

    return data.opportunities
      .filter((o) => {
        if (q && !o.symbol.includes(q) && !o.company_name.toUpperCase().includes(q)) return false;
        if (ivMin > 0 && (o.iv === null || o.iv < ivMin)) return false;
        if (premMin > 0 && o.total_premium < premMin) return false;
        if (oiMin > 0 && o.total_oi < oiMin) return false;
        return true;
      })
      .slice(0, 10);
  }, [data, searchQuery, minIv, minPremium, minOi]);

  const filteredRefs = useMemo(() => {
    if (!data?.reference_contracts) return [];
    const q = searchQuery.trim().toUpperCase();
    return data.reference_contracts.filter(
      (c) => !q || c.symbol.includes(q) || c.company_name.toUpperCase().includes(q)
    );
  }, [data, searchQuery]);

  const selectedRefContract: OptionContractReference | undefined = useMemo(() => {
    return (
      data?.reference_contracts.find((c) => c.ticker === calcTicker || c.symbol === calcTicker) ||
      data?.reference_contracts[0]
    );
  }, [data, calcTicker]);

  // Auto-populate ATM strike estimate when switching calculator stock
  const effectiveStrike = useMemo(() => {
    const parsed = parseFloat(calcStrike);
    if (!isNaN(parsed) && parsed > 0) return parsed;
    if (!selectedRefContract) return 0;
    const spot = selectedRefContract.spot_price;
    const step = spot > 3000 ? 50 : spot > 1000 ? 20 : spot > 400 ? 10 : 5;
    return Math.round(spot / step) * step;
  }, [calcStrike, selectedRefContract]);

  const cePrem = parseFloat(calcCeLtp) || 0;
  const pePrem = parseFloat(calcPeLtp) || 0;
  const calcTotalPrem = cePrem + pePrem;
  const calcLotSize = selectedRefContract?.lot_size || 0;
  const calcMaxProfit = calcTotalPrem * calcLotSize;
  const calcUpperBe = effectiveStrike + calcTotalPrem;
  const calcLowerBe = Math.max(0, effectiveStrike - calcTotalPrem);

  const activeCompany = useMemo(
    () =>
      selectedCompanyTicker
        ? data?.reference_contracts.find((c) => c.ticker === selectedCompanyTicker) || null
        : null,
    [selectedCompanyTicker, data]
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      {/* Risk Warning Banner */}
      <div
        style={{
          padding: "10px 14px",
          borderRadius: "10px",
          background: "rgba(239, 68, 68, 0.08)",
          border: "1px solid rgba(239, 68, 68, 0.35)",
          color: "var(--color-text-primary)",
          fontSize: "12px",
          lineHeight: 1.45,
          display: "flex",
          alignItems: "flex-start",
          gap: "8px",
        }}
      >
        <span style={{ color: "var(--color-sell)", fontWeight: "800", flexShrink: 0 }}>RISK WARNING:</span>
        <span>
          Short straddles have <strong>potentially unlimited upside losses</strong>, substantial downside exposure, and require
          significant SPAN + Exposure and E-4 physical delivery margin. Paper-trading &amp; research only — no real orders are placed.
        </span>
      </div>

      {activeCompany && data ? (
        <CompanyOptionsAnalysis
          company={activeCompany}
          allCompanies={data.reference_contracts}
          availableExpiries={data.available_expiries}
          selectedExpiry={selectedExpiry || data.selected_expiry}
          onChangeExpiry={handleExpiryChange}
          onSelectCompany={(c) => setSelectedCompanyTicker(c.ticker)}
          onBack={() => setSelectedCompanyTicker(null)}
          lastUpdatedFormatted={data.last_updated_formatted}
          dataSource={data.data_source}
        />
      ) : (
        <>

      {/* Header & Controls */}
      <div className="glass-panel" style={{ padding: "clamp(12px, 3vw, 16px)", display: "flex", flexDirection: "column", gap: "12px" }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: "16px", fontWeight: "800", color: "var(--color-text-primary)" }}>
              NIFTY 50 Stock Options — Top 10 Short Straddles
            </h2>
            <div style={{ fontSize: "11px", color: "var(--color-text-muted)", marginTop: "3px" }}>
              Source: <strong>{data?.data_source || "Loading..."}</strong> &middot; Updated:{" "}
              <span>{data?.last_updated_formatted || "—"}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => loadData(selectedExpiry, true)}
            disabled={refreshing || loading}
            style={{
              padding: "7px 14px",
              borderRadius: "8px",
              border: "1px solid var(--border-subtle)",
              background: "var(--accent-ml)",
              color: "#ffffff",
              fontSize: "12px",
              fontWeight: "700",
              cursor: refreshing ? "not-allowed" : "pointer",
              opacity: refreshing ? 0.7 : 1,
            }}
          >
            {refreshing ? "Refreshing..." : "Refresh Option Chain"}
          </button>
        </div>

        {/* Filter Bar */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
            gap: "8px",
          }}
        >
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search symbol (e.g. CIPLA)"
            style={{
              padding: "8px 10px",
              borderRadius: "8px",
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-main)",
              color: "var(--color-text-primary)",
              fontSize: "12px",
            }}
          />

          <select
            value={selectedExpiry}
            onChange={(e) => handleExpiryChange(e.target.value)}
            style={{
              padding: "8px 10px",
              borderRadius: "8px",
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-main)",
              color: "var(--color-text-primary)",
              fontSize: "12px",
            }}
          >
            {(data?.available_expiries || []).map((exp) => (
              <option key={exp.expiry_date} value={exp.expiry_date}>
                {exp.expiry_formatted} ({exp.series} • {exp.days_to_expiry}d)
              </option>
            ))}
          </select>

          <input
            type="number"
            min="0"
            value={minIv}
            onChange={(e) => setMinIv(e.target.value)}
            placeholder="Min IV (%)"
            style={{
              padding: "8px 10px",
              borderRadius: "8px",
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-main)",
              color: "var(--color-text-primary)",
              fontSize: "12px",
            }}
          />

          <input
            type="number"
            min="0"
            value={minPremium}
            onChange={(e) => setMinPremium(e.target.value)}
            placeholder="Min Total Prem (₹)"
            style={{
              padding: "8px 10px",
              borderRadius: "8px",
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-main)",
              color: "var(--color-text-primary)",
              fontSize: "12px",
            }}
          />

          <input
            type="number"
            min="0"
            value={minOi}
            onChange={(e) => setMinOi(e.target.value)}
            placeholder="Min Combined OI"
            style={{
              padding: "8px 10px",
              borderRadius: "8px",
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-main)",
              color: "var(--color-text-primary)",
              fontSize: "12px",
            }}
          />
        </div>
      </div>

      {error && (
        <div
          className="glass-panel"
          style={{ padding: "14px", border: "1px solid var(--color-sell)", color: "var(--color-sell)", fontSize: "12px" }}
        >
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="glass-panel" style={{ padding: "28px", textAlign: "center", fontSize: "13px", color: "var(--color-text-muted)" }}>
          Scanning NIFTY 50 option contracts...
        </div>
      ) : data?.live_option_chain_available ? (
        /* Live Top 10 Short Straddle Opportunities */
        <div className="glass-panel" style={{ padding: "clamp(12px, 3vw, 16px)", display: "flex", flexDirection: "column", gap: "10px" }}>
          <div style={{ fontSize: "13px", fontWeight: "700", color: "var(--color-text-primary)" }}>
            Top {filteredOpportunities.length} Liquid Short Straddle Opportunities (Descending Rank)
          </div>

          {filteredOpportunities.length === 0 ? (
            <div style={{ padding: "20px", textAlign: "center", fontSize: "12px", color: "var(--color-text-muted)" }}>
              No liquid short straddle opportunities match your current filters.
            </div>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px", minWidth: "920px" }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid var(--border-subtle)", color: "var(--color-text-muted)", textAlign: "right" }}>
                    <th style={{ padding: "8px 6px", textAlign: "left" }}>Stock</th>
                    <th style={{ padding: "8px 6px" }}>Spot</th>
                    <th style={{ padding: "8px 6px" }}>ATM Strike</th>
                    <th style={{ padding: "8px 6px" }}>Expiry</th>
                    <th style={{ padding: "8px 6px" }}>CE Prem</th>
                    <th style={{ padding: "8px 6px" }}>PE Prem</th>
                    <th style={{ padding: "8px 6px" }}>Total Prem</th>
                    <th style={{ padding: "8px 6px" }}>Max Profit</th>
                    <th style={{ padding: "8px 6px" }}>Breakevens</th>
                    <th style={{ padding: "8px 6px" }}>Margin</th>
                    <th style={{ padding: "8px 6px" }}>IV</th>
                    <th style={{ padding: "8px 6px" }}>Vol / OI</th>
                    <th style={{ padding: "8px 6px" }}>Score</th>
                    <th style={{ padding: "8px 6px", textAlign: "center" }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredOpportunities.map((opp, idx) => (
                    <tr key={opp.ticker} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                      <td style={{ padding: "9px 6px", textAlign: "left" }}>
                        <div style={{ fontWeight: "800", color: "var(--color-text-primary)" }}>
                          #{idx + 1} {opp.symbol}
                        </div>
                        <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>{opp.company_name}</div>
                      </td>
                      <td style={{ padding: "9px 6px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                        ₹{opp.spot_price.toLocaleString("en-IN")}
                      </td>
                      <td style={{ padding: "9px 6px", textAlign: "right", fontWeight: "700" }}>₹{opp.atm_strike}</td>
                      <td style={{ padding: "9px 6px", textAlign: "right", whiteSpace: "nowrap" }}>{opp.expiry_formatted}</td>
                      <td style={{ padding: "9px 6px", textAlign: "right" }}>₹{opp.ce_ltp.toFixed(2)}</td>
                      <td style={{ padding: "9px 6px", textAlign: "right" }}>₹{opp.pe_ltp.toFixed(2)}</td>
                      <td style={{ padding: "9px 6px", textAlign: "right", fontWeight: "800", color: "var(--color-buy)" }}>
                        ₹{opp.total_premium.toFixed(2)}
                      </td>
                      <td style={{ padding: "9px 6px", textAlign: "right", fontWeight: "800", color: "var(--color-buy)" }}>
                        ₹{opp.max_profit.toLocaleString("en-IN")}
                      </td>
                      <td style={{ padding: "9px 6px", textAlign: "right", whiteSpace: "nowrap" }}>
                        ₹{opp.lower_breakeven} – ₹{opp.upper_breakeven}
                      </td>
                      <td style={{ padding: "9px 6px", textAlign: "right" }}>
                        {opp.required_margin !== null ? `₹${opp.required_margin.toLocaleString("en-IN")}` : "Check Broker"}
                      </td>
                      <td style={{ padding: "9px 6px", textAlign: "right" }}>{opp.iv !== null ? `${opp.iv.toFixed(1)}%` : "—"}</td>
                      <td style={{ padding: "9px 6px", textAlign: "right", fontSize: "11px" }}>
                        {opp.total_volume.toLocaleString("en-IN")} / {opp.total_oi.toLocaleString("en-IN")}
                      </td>
                      <td style={{ padding: "9px 6px", textAlign: "right", fontWeight: "800", color: "var(--accent-ml)" }}>
                        {opp.score}
                      </td>
                      <td style={{ padding: "9px 6px", textAlign: "center" }}>
                        <button
                          type="button"
                          onClick={() => setDetailOpp(opp)}
                          style={{
                            padding: "4px 10px",
                            borderRadius: "6px",
                            border: "1px solid var(--border-subtle)",
                            background: "var(--bg-main)",
                            color: "var(--color-text-primary)",
                            fontSize: "11px",
                            fontWeight: "700",
                            cursor: "pointer",
                          }}
                        >
                          View Details
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        /* Informative Unavailable State + Real Contract Specs & Calculator (Zero Fabricated Quotes) */
        <>
          <div
            className="glass-panel"
            style={{
              padding: "14px 16px",
              border: "1px solid rgba(245, 158, 11, 0.45)",
              background: "rgba(245, 158, 11, 0.08)",
              fontSize: "12px",
              lineHeight: 1.5,
            }}
          >
            <div style={{ fontWeight: "800", color: "var(--color-text-primary)", marginBottom: "4px" }}>
              Live Option-Chain Feed Currently Unavailable
            </div>
            <div style={{ color: "var(--color-text-secondary)" }}>
              No real-time NSE stock option-chain API is connected right now. Per strict data-integrity rules,{" "}
              <strong>no synthetic CE/PE premiums, IV, OI, volume, or margin values have been generated</strong>. You can
              use the Short Straddle Calculator below with live CE &amp; PE LTPs from your broker/NSE terminal alongside
              verified NSE lot sizes and spot prices.
            </div>
          </div>

          {/* Short Straddle Calculator using Actual Lot Sizes */}
          <div className="glass-panel" style={{ padding: "clamp(12px, 3vw, 16px)", display: "flex", flexDirection: "column", gap: "12px" }}>
            <div style={{ fontSize: "14px", fontWeight: "800", color: "var(--color-text-primary)" }}>
              Short Straddle Calculator (Verified NSE Lot Sizes)
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                gap: "10px",
              }}
            >
              <div>
                <div style={{ fontSize: "11px", color: "var(--color-text-muted)", marginBottom: "4px" }}>Stock</div>
                <select
                  value={selectedRefContract?.ticker || ""}
                  onChange={(e) => {
                    setCalcTicker(e.target.value);
                    setCalcStrike("");
                  }}
                  style={{
                    width: "100%",
                    padding: "8px",
                    borderRadius: "8px",
                    border: "1px solid var(--border-subtle)",
                    background: "var(--bg-main)",
                    color: "var(--color-text-primary)",
                    fontSize: "12px",
                  }}
                >
                  {(data?.reference_contracts || []).map((c) => (
                    <option key={c.ticker} value={c.ticker}>
                      {c.symbol} (Lot {c.lot_size})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div style={{ fontSize: "11px", color: "var(--color-text-muted)", marginBottom: "4px" }}>
                  ATM Strike (Spot ₹{selectedRefContract?.spot_price ?? "—"})
                </div>
                <input
                  type="number"
                  value={calcStrike}
                  onChange={(e) => setCalcStrike(e.target.value)}
                  placeholder={String(effectiveStrike)}
                  style={{
                    width: "100%",
                    padding: "8px",
                    borderRadius: "8px",
                    border: "1px solid var(--border-subtle)",
                    background: "var(--bg-main)",
                    color: "var(--color-text-primary)",
                    fontSize: "12px",
                  }}
                />
              </div>

              <div>
                <div style={{ fontSize: "11px", color: "var(--color-text-muted)", marginBottom: "4px" }}>Sell ATM CE LTP (₹)</div>
                <input
                  type="number"
                  step="0.05"
                  min="0"
                  value={calcCeLtp}
                  onChange={(e) => setCalcCeLtp(e.target.value)}
                  placeholder="Enter live CE LTP"
                  style={{
                    width: "100%",
                    padding: "8px",
                    borderRadius: "8px",
                    border: "1px solid var(--border-subtle)",
                    background: "var(--bg-main)",
                    color: "var(--color-text-primary)",
                    fontSize: "12px",
                  }}
                />
              </div>

              <div>
                <div style={{ fontSize: "11px", color: "var(--color-text-muted)", marginBottom: "4px" }}>Sell ATM PE LTP (₹)</div>
                <input
                  type="number"
                  step="0.05"
                  min="0"
                  value={calcPeLtp}
                  onChange={(e) => setCalcPeLtp(e.target.value)}
                  placeholder="Enter live PE LTP"
                  style={{
                    width: "100%",
                    padding: "8px",
                    borderRadius: "8px",
                    border: "1px solid var(--border-subtle)",
                    background: "var(--bg-main)",
                    color: "var(--color-text-primary)",
                    fontSize: "12px",
                  }}
                />
              </div>
            </div>

            {/* Calculated Output Cards */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
                gap: "8px",
              }}
            >
              <div style={{ padding: "10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
                <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>Total Premium</div>
                <div style={{ fontSize: "15px", fontWeight: "800", color: "var(--color-buy)" }}>
                  ₹{calcTotalPrem.toFixed(2)} / sh
                </div>
              </div>
              <div style={{ padding: "10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
                <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>Max Profit (1 Lot = {calcLotSize})</div>
                <div style={{ fontSize: "15px", fontWeight: "800", color: "var(--color-buy)" }}>
                  ₹{calcMaxProfit.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                </div>
              </div>
              <div style={{ padding: "10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
                <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>Lower Breakeven</div>
                <div style={{ fontSize: "15px", fontWeight: "800", color: "var(--color-text-primary)" }}>
                  ₹{calcLowerBe.toFixed(2)}
                </div>
              </div>
              <div style={{ padding: "10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
                <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>Upper Breakeven</div>
                <div style={{ fontSize: "15px", fontWeight: "800", color: "var(--color-text-primary)" }}>
                  ₹{calcUpperBe.toFixed(2)}
                </div>
              </div>
              <div style={{ padding: "10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
                <div style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>Max Loss</div>
                <div style={{ fontSize: "12px", fontWeight: "700", color: "var(--color-sell)" }}>
                  Unlimited (Upside)
                </div>
              </div>
            </div>
          </div>

          {/* Eligible NIFTY 50 Reference Contracts */}
          <div className="glass-panel" style={{ padding: "clamp(12px, 3vw, 16px)", display: "flex", flexDirection: "column", gap: "10px" }}>
            <div style={{ fontSize: "13px", fontWeight: "700", color: "var(--color-text-primary)" }}>
              Eligible NIFTY 50 F&amp;O Constituents ({filteredRefs.length}) — Contract Reference
            </div>
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px", minWidth: "620px" }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid var(--border-subtle)", color: "var(--color-text-muted)", textAlign: "right" }}>
                    <th style={{ padding: "8px 6px", textAlign: "left" }}>Stock</th>
                    <th style={{ padding: "8px 6px" }}>Spot Price</th>
                    <th style={{ padding: "8px 6px" }}>Lot Size</th>
                    <th style={{ padding: "8px 6px" }}>Contract Value</th>
                    <th style={{ padding: "8px 6px" }}>Expiry</th>
                    <th style={{ padding: "8px 6px" }}>HV20 (Hist.)</th>
                    <th style={{ padding: "8px 6px", textAlign: "center" }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRefs.map((c) => (
                    <tr key={c.ticker} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                      <td style={{ padding: "8px 6px", textAlign: "left" }}>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedCompanyTicker(c.ticker);
                            window.scrollTo({ top: 0, behavior: "smooth" });
                          }}
                          style={{
                            background: "transparent",
                            border: "none",
                            padding: 0,
                            textAlign: "left",
                            cursor: "pointer",
                          }}
                        >
                          <span style={{ fontWeight: "800", color: "var(--accent-ml)" }}>{c.symbol}</span>{" "}
                          <span style={{ fontSize: "11px", color: "var(--color-text-muted)" }}>{c.company_name}</span>
                        </button>
                      </td>
                      <td style={{ padding: "8px 6px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                        ₹{c.spot_price.toLocaleString("en-IN")}
                      </td>
                      <td style={{ padding: "8px 6px", textAlign: "right" }}>{c.lot_size}</td>
                      <td style={{ padding: "8px 6px", textAlign: "right" }}>
                        ₹{c.notional_value.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                      </td>
                      <td style={{ padding: "8px 6px", textAlign: "right" }}>{c.expiry_formatted}</td>
                      <td style={{ padding: "8px 6px", textAlign: "right" }}>{c.hv20 !== null ? `${c.hv20.toFixed(1)}%` : "—"}</td>
                      <td style={{ padding: "8px 6px", textAlign: "center" }}>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedCompanyTicker(c.ticker);
                            window.scrollTo({ top: 0, behavior: "smooth" });
                          }}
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
                          Select
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* View Details Modal (when live option-chain data is available) */}
      {detailOpp && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.55)",
            zIndex: 1000,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "16px",
          }}
          onClick={() => setDetailOpp(null)}
        >
          <div
            className="glass-panel"
            style={{ width: "100%", maxWidth: "560px", padding: "18px", display: "flex", flexDirection: "column", gap: "12px" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <h3 style={{ margin: 0, fontSize: "16px", fontWeight: "800" }}>
                  {detailOpp.symbol} — Short Straddle Details
                </h3>
                <div style={{ fontSize: "11px", color: "var(--color-text-muted)" }}>
                  {detailOpp.company_name} &middot; Expiry {detailOpp.expiry_formatted} &middot; Lot {detailOpp.lot_size}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDetailOpp(null)}
                style={{ background: "transparent", border: "none", fontSize: "18px", cursor: "pointer", color: "var(--color-text-muted)" }}
              >
                ✕
              </button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", fontSize: "12px" }}>
              <div style={{ padding: "10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
                <div style={{ fontWeight: "800", color: "var(--color-sell)", marginBottom: "6px" }}>
                  SELL 1 ATM CALL ({detailOpp.atm_strike} CE)
                </div>
                <div>LTP: <strong>₹{detailOpp.ce_ltp.toFixed(2)}</strong></div>
                <div>IV: <strong>{detailOpp.ce_iv !== null ? `${detailOpp.ce_iv}%` : "—"}</strong></div>
                <div>OI: <strong>{detailOpp.ce_oi.toLocaleString("en-IN")}</strong></div>
                <div>Volume: <strong>{detailOpp.ce_volume.toLocaleString("en-IN")}</strong></div>
              </div>
              <div style={{ padding: "10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)" }}>
                <div style={{ fontWeight: "800", color: "var(--color-sell)", marginBottom: "6px" }}>
                  SELL 1 ATM PUT ({detailOpp.atm_strike} PE)
                </div>
                <div>LTP: <strong>₹{detailOpp.pe_ltp.toFixed(2)}</strong></div>
                <div>IV: <strong>{detailOpp.pe_iv !== null ? `${detailOpp.pe_iv}%` : "—"}</strong></div>
                <div>OI: <strong>{detailOpp.pe_oi.toLocaleString("en-IN")}</strong></div>
                <div>Volume: <strong>{detailOpp.pe_volume.toLocaleString("en-IN")}</strong></div>
              </div>
            </div>

            <div style={{ padding: "10px", borderRadius: "8px", background: "var(--bg-main)", border: "1px solid var(--border-subtle)", fontSize: "12px" }}>
              <div style={{ fontWeight: "800", marginBottom: "6px" }}>Transparent Ranking Factors (Score: {detailOpp.score}/100)</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "4px", color: "var(--color-text-secondary)" }}>
                <div>Premium Yield: {detailOpp.scoring_factors.premium_yield_score} / 25</div>
                <div>Implied Volatility: {detailOpp.scoring_factors.iv_score} / 20</div>
                <div>Liquidity (OI+Vol): {detailOpp.scoring_factors.liquidity_score} / 25</div>
                <div>Spread Tightness: {detailOpp.scoring_factors.spread_score} / 15</div>
                <div>Margin Efficiency: {detailOpp.scoring_factors.margin_efficiency_score} / 15</div>
              </div>
            </div>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}

