"use client";

import React, { useEffect, useState, useRef } from "react";
import {
  fetchMarketStatus,
  fetchStocks,
  fetchStockDetail,
  fetchStockChart,
  fetchPaperAccount,
  StockOverview,
  MarketStatus,
  StockDetail,
  ChartDataPoint,
  PaperAccount,
  TradingUser,
  PAPER_TRADING_USERS,
  getActiveTradingUser,
  getWsBase,
} from "../utils/api";

import DashboardHeader from "../components/DashboardHeader";
import StockSelector from "../components/StockSelector";
import AgentTerminal from "../components/AgentTerminal";
import OpportunitiesDashboard from "../components/OpportunitiesDashboard";
import FuturesResearch from "../components/FuturesResearch";
import FuturesScanners from "../components/FuturesScanners";
import ProbabilityHeatmap from "../components/ProbabilityHeatmap";
import ShortTermPicks from "../components/ShortTermPicks";
import MultiBaggerPicks from "../components/MultiBaggerPicks";
import PaperTradingDashboard from "../components/PaperTradingDashboard";
import TradeModal from "../components/TradeModal";
import FuturesTradeModal from "../components/FuturesTradeModal";
import MobileBottomNav, { MobileTab } from "../components/MobileBottomNav";
import UserProfileView from "../components/UserProfileView";
import WatchlistView from "../components/WatchlistView";
import OptionsView from "../components/OptionsView";

type ExploreSubView =
  | "opportunities"
  | "shortterm"
  | "multibagger"
  | "scanners"
  | "research"
  | "heatmap"
  | "stream";

export default function Home() {
  const [stocks, setStocks] = useState<StockOverview[]>([]);
  const [marketStatus, setMarketStatus] = useState<MarketStatus | null>(null);
  const [marketError, setMarketError] = useState<string | null>(null);
  const [selectedTicker, setSelectedTicker] = useState("RELIANCE");
  const [detail, setDetail] = useState<StockDetail | null>(null);
  const [chartData, setChartData] = useState<ChartDataPoint[]>([]);
  const [chartInterval, setChartInterval] = useState("1d");

  // Unified 5-tab navigation (100% consistent across desktop and mobile)
  const [navTab, setNavTab] = useState<MobileTab>("explore");
  const [exploreView, setExploreView] = useState<ExploreSubView>("opportunities");

  // Global Paper Trading Modal states (Equity + Futures)
  const [activePaperUser, setActivePaperUser] = useState<TradingUser>(PAPER_TRADING_USERS[0]);
  const [userHydrated, setUserHydrated] = useState(false);
  const [globalTradeModalOpen, setGlobalTradeModalOpen] = useState(false);
  const [modalTradeTicker, setModalTradeTicker] = useState("RELIANCE");
  const [modalTradeType, setModalTradeType] = useState<"BUY" | "SELL">("BUY");
  const [globalFuturesModalOpen, setGlobalFuturesModalOpen] = useState(false);
  const [modalFuturesTicker, setModalFuturesTicker] = useState("HINDALCO");
  const [modalFuturesSide, setModalFuturesSide] = useState<"BUY" | "SELL">("BUY");
  const [modalFuturesLots, setModalFuturesLots] = useState<number>(1);
  const [paperAccount, setPaperAccount] = useState<PaperAccount | null>(null);

  // WebSocket / streaming states
  const [terminalLogs, setTerminalLogs] = useState<string[]>([]);
  const wsRef = useRef<WebSocket | null>(null);

  // Initial & periodic live market load
  const loadMarketAndStocks = async () => {
    try {
      const statusRes = await fetchMarketStatus();
      setMarketStatus(statusRes);
      setMarketError(null);

      const stocksRes = await fetchStocks();
      setStocks(stocksRes);
    } catch (e: unknown) {
      console.error("Error fetching initial load:", e);
      setMarketError(e instanceof Error ? e.message : "Failed to load live market feed.");
    }
  };

  useEffect(() => {
    loadMarketAndStocks();
    const pollInterval = marketStatus?.is_market_open ? 10000 : 30000;
    const interval = setInterval(loadMarketAndStocks, pollInterval);
    return () => clearInterval(interval);
  }, [marketStatus?.is_market_open]);

  // On ticker change, load full detail & chart
  const loadTickerDetails = async (ticker: string) => {
    try {
      const detailRes = await fetchStockDetail(ticker);
      setDetail(detailRes);

      const chartRes = await fetchStockChart(ticker, chartInterval);
      setChartData(chartRes);
    } catch (e) {
      console.error(`Error loading details for ${ticker}:`, e);
    }
  };

  useEffect(() => {
    loadTickerDetails(selectedTicker);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTicker, chartInterval]);

  // Connect to WebSocket streaming
  useEffect(() => {
    let ws: WebSocket | null = null;
    try {
      const wsUrl = getWsBase();
      ws = new WebSocket(`${wsUrl}/ws/live`);
      wsRef.current = ws;

      ws.onopen = () => {
        ws?.send(JSON.stringify({ subscribe: selectedTicker }));
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.ticker === selectedTicker) {
            setStocks((prev) =>
              prev.map((s) =>
                s.ticker === data.ticker
                  ? {
                      ...s,
                      price: data.price || data.simulated_price,
                      change_pct: data.pct_change !== undefined ? data.pct_change : s.change_pct,
                    }
                  : s
              )
            );

            if (detail && detail.ticker === data.ticker) {
              setDetail((prev) =>
                prev ? { ...prev, master_score: data.master_score, recommendation: data.recommendation } : null
              );
            }

            setTerminalLogs((prev) => {
              const combined = [...prev, ...data.agent_logs];
              return combined.slice(-60);
            });
          }
        } catch (err) {
          console.error("Error processing WebSocket message:", err);
        }
      };

      ws.onerror = (e) => {
        console.warn("WebSocket disconnected or unsupported:", e);
      };
    } catch (err) {
      console.warn("WebSocket connection could not be established:", err);
    }

    return () => {
      if (ws) ws.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTicker]);

  // Handle stock select
  const handleSelectStock = (ticker: string) => {
    setSelectedTicker(ticker);
    setTerminalLogs([]);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ subscribe: ticker }));
    }
  };

  // Switch to stock research view and select stock
  const handleInspectStockInResearch = (ticker: string) => {
    handleSelectStock(ticker);
    setNavTab("explore");
    setExploreView("research");
  };

  useEffect(() => {
    const saved = getActiveTradingUser();
    setActivePaperUser(saved);
    setUserHydrated(true);
  }, []);

  useEffect(() => {
    if (!userHydrated) return;
    let cancelled = false;
    fetchPaperAccount(activePaperUser.id)
      .then((acc) => {
        if (!cancelled) setPaperAccount(acc);
      })
      .catch(console.error);
    return () => {
      cancelled = true;
    };
  }, [userHydrated, activePaperUser.id]);

  // Refresh both market quotes and paper account
  const handleRefreshAll = () => {
    loadMarketAndStocks();
    fetchPaperAccount(activePaperUser.id)
      .then(setPaperAccount)
      .catch(console.error);
  };

  useEffect(() => {
    const handler = (e: CustomEvent<string>) => {
      if (e.detail) {
        handleInspectStockInResearch(e.detail);
      }
    };
    window.addEventListener("select-stock", handler as EventListener);

    const tradeHandler = (e: CustomEvent<{ ticker?: string; type?: "BUY" | "SELL" }>) => {
      if (e.detail?.ticker) {
        setModalTradeTicker(e.detail.ticker);
        setModalTradeType(e.detail.type || "BUY");
        setGlobalTradeModalOpen(true);
      }
    };
    window.addEventListener("open-paper-trade", tradeHandler as EventListener);

    const futuresTradeHandler = (e: CustomEvent<{ ticker?: string; side?: string; lots?: number }>) => {
      if (e.detail?.ticker) {
        setModalFuturesTicker(e.detail.ticker);
        setModalFuturesSide(e.detail.side === "SELL" ? "SELL" : "BUY");
        setModalFuturesLots(Math.max(1, Number(e.detail.lots) || 1));
        setGlobalFuturesModalOpen(true);
      }
    };
    window.addEventListener("open-futures-trade", futuresTradeHandler as EventListener);

    const userChangeHandler = (e: CustomEvent<TradingUser>) => {
      if (e.detail) {
        setActivePaperUser(e.detail);
      }
    };
    window.addEventListener("paper-user-changed", userChangeHandler as EventListener);

    const accountUpdateHandler = (e: CustomEvent<{ account?: PaperAccount }>) => {
      if (e.detail?.account) {
        setPaperAccount(e.detail.account);
      }
    };
    window.addEventListener("paper-account-updated", accountUpdateHandler as EventListener);

    return () => {
      window.removeEventListener("select-stock", handler as EventListener);
      window.removeEventListener("open-paper-trade", tradeHandler as EventListener);
      window.removeEventListener("open-futures-trade", futuresTradeHandler as EventListener);
      window.removeEventListener("paper-user-changed", userChangeHandler as EventListener);
      window.removeEventListener("paper-account-updated", accountUpdateHandler as EventListener);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const totalActivePositions =
    (paperAccount?.holdings.length ?? 0) + (paperAccount?.futures_positions?.length ?? 0);

  const desktopNavItems: { id: MobileTab; label: string; badge?: number }[] = [
    { id: "explore", label: "Explore" },
    { id: "watchlist", label: "Watchlist" },
    { id: "trade", label: "Trade" },
    { id: "options", label: "Options" },
    { id: "portfolio", label: "Portfolio", badge: totalActivePositions > 0 ? totalActivePositions : undefined },
    { id: "account", label: "Account" },
  ];

  const exploreSubItems: { id: ExploreSubView; label: string }[] = [
    { id: "opportunities", label: "Opportunities" },
    { id: "shortterm", label: "Short-Term" },
    { id: "multibagger", label: "Multi-Baggers" },
    { id: "scanners", label: "Scanners" },
    { id: "research", label: "Stock Details" },
    { id: "heatmap", label: "Heatmap" },
    { id: "stream", label: "Live Console" },
  ];

  return (
    <div className="page-main-container">
      {/* 1. Simplified Dashboard Header (NIFTY 50, BANK NIFTY, Portfolio Value, Available Cash, Total P&L) */}
      <DashboardHeader
        status={marketStatus}
        account={paperAccount}
        onRefresh={handleRefreshAll}
        error={marketError}
        activeUserName={activePaperUser.name}
      />

      {/* 2. Desktop Navigation (Consistent 5 items: Explore, Watchlist, Trade, Portfolio, Account) */}
      <div className="desktop-tab-container tab-container" role="tablist" aria-label="Primary Navigation">
        {desktopNavItems.map((tab) => {
          const isActive = navTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setNavTab(tab.id)}
              style={{
                fontSize: "13px",
                padding: "8px 16px",
                border: `1px solid ${isActive ? "var(--accent-ml)" : "var(--border-subtle)"}`,
                borderRadius: "8px",
                background: isActive ? "var(--accent-ml)" : "var(--bg-card)",
                color: isActive ? "#ffffff" : "var(--color-text-secondary)",
                fontWeight: "700",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
              }}
            >
              <span>{tab.label}</span>
              {tab.badge !== undefined && (
                <span
                  style={{
                    background: isActive ? "rgba(255,255,255,0.22)" : "var(--color-buy)",
                    color: "#ffffff",
                    fontSize: "10px",
                    fontWeight: "800",
                    padding: "1px 6px",
                    borderRadius: "10px",
                  }}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 3. Unified Explore Sub-Navigation (No duplicate desktop/mobile bars) */}
      {navTab === "explore" && (
        <div className="unified-subtabs-bar hide-scrollbar" aria-label="Explore Views">
          {exploreSubItems.map((sub) => {
            const isSubActive = exploreView === sub.id;
            return (
              <button
                key={sub.id}
                type="button"
                onClick={() => setExploreView(sub.id)}
                style={{
                  padding: "6px 12px",
                  borderRadius: "18px",
                  fontSize: "11.5px",
                  fontWeight: "700",
                  whiteSpace: "nowrap",
                  background: isSubActive ? "rgba(79, 70, 229, 0.12)" : "var(--bg-card)",
                  color: isSubActive ? "var(--accent-ml)" : "var(--color-text-secondary)",
                  border: `1px solid ${isSubActive ? "var(--accent-ml)" : "var(--border-subtle)"}`,
                  cursor: "pointer",
                }}
              >
                {sub.label}
              </button>
            );
          })}
        </div>
      )}

      {/* VIEW: EXPLORE */}
      {navTab === "explore" && exploreView === "opportunities" && (
        <div className="animate-fade-in">
          <OpportunitiesDashboard
            onSelectStock={handleInspectStockInResearch}
            onNavigateToTab={(tab) => {
              if (tab === "dashboard") setExploreView("opportunities");
              else if (tab === "research") setExploreView("research");
              else if (tab === "scanners") setExploreView("scanners");
              else if (tab === "stream") setExploreView("stream");
            }}
          />
        </div>
      )}

      {navTab === "explore" && exploreView === "shortterm" && (
        <div className="animate-fade-in">
          <ShortTermPicks onSelectStock={handleInspectStockInResearch} />
        </div>
      )}

      {navTab === "explore" && exploreView === "multibagger" && (
        <div className="animate-fade-in">
          <MultiBaggerPicks onSelectStock={handleInspectStockInResearch} />
        </div>
      )}

      {navTab === "explore" && exploreView === "scanners" && (
        <div className="animate-fade-in">
          <FuturesScanners />
        </div>
      )}

      {navTab === "explore" && exploreView === "research" && (
        <div className="animate-fade-in research-layout-grid" style={{ alignItems: "start" }}>
          <StockSelector stocks={stocks} selectedTicker={selectedTicker} onSelect={handleSelectStock} />
          <FuturesResearch
            selectedTicker={selectedTicker}
            chartData={chartData}
            chartInterval={chartInterval}
            onIntervalChange={setChartInterval}
          />
        </div>
      )}

      {navTab === "explore" && exploreView === "heatmap" && (
        <div className="animate-fade-in">
          <ProbabilityHeatmap
            stocks={stocks}
            onSelectStock={handleInspectStockInResearch}
            onSwitchTab={(tab) => {
              if (tab === "terminal" || tab === "research") setExploreView("research");
            }}
          />
        </div>
      )}

      {navTab === "explore" && exploreView === "stream" && (
        <div
          className="glass-panel animate-fade-in"
          style={{ padding: "clamp(12px, 3vw, 18px)", display: "flex", flexDirection: "column", gap: "12px" }}
        >
          <h3
            style={{
              fontSize: "14px",
              fontWeight: "800",
              color: "var(--color-text-primary)",
              borderBottom: "1px solid var(--border-subtle)",
              paddingBottom: "6px",
              margin: 0,
            }}
          >
            Live Consensus Stream
          </h3>
          <AgentTerminal logs={terminalLogs} />
        </div>
      )}

      {/* VIEW: WATCHLIST */}
      {navTab === "watchlist" && (
        <div className="animate-fade-in">
          <WatchlistView
            key={activePaperUser.id}
            stocks={stocks}
            userId={activePaperUser.id}
            userName={activePaperUser.name}
            onSelectStock={handleInspectStockInResearch}
          />
        </div>
      )}

      {/* VIEW: TRADE (Paper Trading Order Form) */}
      {navTab === "trade" && (
        <div className="animate-fade-in">
          <PaperTradingDashboard
            stocks={stocks}
            initialAccount={paperAccount}
            onAccountUpdated={setPaperAccount}
            onSelectStock={handleInspectStockInResearch}
            viewMode="trade"
            onSwitchView={(mode) => setNavTab(mode === "portfolio" ? "portfolio" : "trade")}
          />
        </div>
      )}

      {/* VIEW: OPTIONS (NIFTY 50 Stock Options Short Straddles) */}
      {navTab === "options" && (
        <div className="animate-fade-in">
          <OptionsView />
        </div>
      )}

      {/* VIEW: PORTFOLIO (Unified Open Positions + Order History) */}
      {navTab === "portfolio" && (
        <div className="animate-fade-in">
          <PaperTradingDashboard
            stocks={stocks}
            initialAccount={paperAccount}
            onAccountUpdated={setPaperAccount}
            onSelectStock={handleInspectStockInResearch}
            viewMode="portfolio"
            onSwitchView={(mode) => setNavTab(mode === "trade" ? "trade" : "portfolio")}
          />
        </div>
      )}

      {/* VIEW: ACCOUNT (10 Trading Profiles Switcher & Account Reset) */}
      {navTab === "account" && (
        <div className="animate-fade-in">
          <UserProfileView
            activeUser={activePaperUser}
            account={paperAccount}
            onUserChanged={(u) => setActivePaperUser(u)}
            onAccountUpdated={(acc) => setPaperAccount(acc)}
            onNavigateTab={(tab) => {
              if (tab === "portfolio" || tab === "papertrading") setNavTab("portfolio");
              else if (tab === "trade") setNavTab("trade");
              else if (tab === "watchlist") setNavTab("watchlist");
              else if (tab === "research") {
                setNavTab("explore");
                setExploreView("research");
              } else setNavTab("explore");
            }}
          />
        </div>
      )}

      {/* Global Equity Trade Modal */}
      {(() => {
        const modalStock = stocks.find((s) => s.ticker === modalTradeTicker);
        const modalHolding = paperAccount?.holdings.find((h) => h.ticker === modalTradeTicker);
        const modalPrice = modalStock?.price || modalHolding?.current_price || 1000.0;
        const modalOwnedQty = modalHolding?.quantity || 0;
        return (
          <TradeModal
            isOpen={globalTradeModalOpen}
            onClose={() => setGlobalTradeModalOpen(false)}
            ticker={modalTradeTicker}
            initialOrderType={modalTradeType}
            currentPrice={modalPrice}
            availableCash={paperAccount?.available_cash ?? 10000000.0}
            ownedQuantity={modalOwnedQty}
            userId={activePaperUser.id}
            onTradeExecuted={(updated) => {
              setPaperAccount(updated);
            }}
          />
        );
      })()}

      {/* Global Futures Trade Modal */}
      <FuturesTradeModal
        isOpen={globalFuturesModalOpen}
        onClose={() => setGlobalFuturesModalOpen(false)}
        ticker={modalFuturesTicker}
        initialSide={modalFuturesSide}
        initialLots={modalFuturesLots}
        availableCash={paperAccount?.available_cash ?? 10000000.0}
        userId={activePaperUser.id}
        onTradeExecuted={(updated) => {
          setPaperAccount(updated);
        }}
      />

      {/* Mobile Fixed Bottom Navigation (Exact 5-item parity with Desktop) */}
      <MobileBottomNav
        activeTab={navTab}
        onChangeTab={setNavTab}
        positionsCount={totalActivePositions}
      />
    </div>
  );
}
