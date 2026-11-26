"""
Nifty 50 Constituent Stock Options — Short Straddle Scanner Service
Provides verified NSE contract specifications, realized volatility context,
and short straddle ranking when a live option-chain feed is available.
Never fabricates option premiums, IV, OI, volume, or margin values.
"""

import os
import csv
import math
import json
import time
import threading
import urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo
from typing import Dict, Any, List, Optional

from market_service import get_all_live_stocks, NSE_STOCK_TICKERS
from futures_contracts import get_contract_spec, get_futures_config, NSE_DISPLAY_SYMBOLS

IST = ZoneInfo("Asia/Kolkata")
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")

_CACHE_LOCK = threading.Lock()
_HV_CACHE: Dict[str, Optional[float]] = {}
_SCAN_CACHE: Dict[str, Dict[str, Any]] = {}
SCAN_CACHE_TTL_SECONDS = 180  # Minimize Vercel CPU & external calls

COMPANY_NAMES = {
    "ADANIENT": "Adani Enterprises Ltd.",
    "ADANIPORTS": "Adani Ports & SEZ Ltd.",
    "APOLLOHOSP": "Apollo Hospitals Enterprise Ltd.",
    "ASIANPAINT": "Asian Paints Ltd.",
    "AXISBANK": "Axis Bank Ltd.",
    "BAJAJFINSV": "Bajaj Finserv Ltd.",
    "BAJAJ_AUTO": "Bajaj Auto Ltd.",
    "BAJFINANCE": "Bajaj Finance Ltd.",
    "BHARTIARTL": "Bharti Airtel Ltd.",
    "BPCL": "Bharat Petroleum Corp. Ltd.",
    "BRITANNIA": "Britannia Industries Ltd.",
    "CIPLA": "Cipla Ltd.",
    "COALINDIA": "Coal India Ltd.",
    "DIVISLAB": "Divi's Laboratories Ltd.",
    "DRREDDY": "Dr. Reddy's Laboratories Ltd.",
    "EICHERMOT": "Eicher Motors Ltd.",
    "GRASIM": "Grasim Industries Ltd.",
    "HCLTECH": "HCL Technologies Ltd.",
    "HDFCBANK": "HDFC Bank Ltd.",
    "HEROMOTOCO": "Hero MotoCorp Ltd.",
    "HINDALCO": "Hindalco Industries Ltd.",
    "HINDUNILVR": "Hindustan Unilever Ltd.",
    "ICICIBANK": "ICICI Bank Ltd.",
    "INDUSINDBK": "IndusInd Bank Ltd.",
    "INFYS": "Infosys Ltd.",
    "IOC": "Indian Oil Corporation Ltd.",
    "ITC": "ITC Ltd.",
    "JSWSTEEL": "JSW Steel Ltd.",
    "KOTAKBANK": "Kotak Mahindra Bank Ltd.",
    "LT": "Larsen & Toubro Ltd.",
    "LTIM": "LTIMindtree Ltd.",
    "MARUTI": "Maruti Suzuki India Ltd.",
    "MM": "Mahindra & Mahindra Ltd.",
    "NESTLEIND": "Nestle India Ltd.",
    "NTPC": "NTPC Ltd.",
    "ONGC": "Oil & Natural Gas Corp. Ltd.",
    "POWERGRID": "Power Grid Corp. of India Ltd.",
    "RELIANCE": "Reliance Industries Ltd.",
    "SBILIFE": "SBI Life Insurance Co. Ltd.",
    "SBIN": "State Bank of India",
    "SHRIRAMFIN": "Shriram Finance Ltd.",
    "SUNPHARMA": "Sun Pharmaceutical Inds. Ltd.",
    "TATACONSUM": "Tata Consumer Products Ltd.",
    "TATAMOTORS": "Tata Motors Ltd.",
    "TATASTEEL": "Tata Steel Ltd.",
    "TCS": "Tata Consultancy Services Ltd.",
    "TECHM": "Tech Mahindra Ltd.",
    "TITAN": "Titan Company Ltd.",
    "ULTRACEMCO": "UltraTech Cement Ltd.",
    "WIPRO": "Wipro Ltd.",
}


def _compute_hv20_once(ticker: str) -> Optional[float]:
    """Computes 20-day annualized realized volatility from local daily CSVs (cached)."""
    if ticker in _HV_CACHE:
        return _HV_CACHE[ticker]

    csv_path = os.path.join(DATA_DIR, f"{ticker}_daily.csv")
    hv20: Optional[float] = None
    try:
        if os.path.exists(csv_path):
            closes: List[float] = []
            with open(csv_path, "r", encoding="utf-8") as f:
                reader = csv.DictReader(f)
                for row in reader:
                    try:
                        closes.append(float(row["Close"]))
                    except Exception:
                        pass
            if len(closes) >= 22:
                rets = [math.log(closes[i] / closes[i - 1]) for i in range(-20, 0)]
                mean_r = sum(rets) / len(rets)
                var_r = sum((r - mean_r) ** 2 for r in rets) / (len(rets) - 1)
                hv20 = round(math.sqrt(var_r) * math.sqrt(252) * 100.0, 2)
    except Exception:
        hv20 = None

    _HV_CACHE[ticker] = hv20
    return hv20


def _fetch_external_option_chain(symbol: str, expiry_date: Optional[str]) -> Optional[Dict[str, Any]]:
    """
    Fetches live option-chain data ONLY if a reliable OPTION_CHAIN_API_URL is configured
    and responds with valid JSON. Does not spoof cookies or bypass anti-bot controls.
    """
    api_template = os.environ.get("OPTION_CHAIN_API_URL", "").strip()
    if not api_template:
        return None

    url = api_template.replace("{symbol}", urllib.parse.quote(symbol))
    if expiry_date:
        url = url.replace("{expiry}", urllib.parse.quote(expiry_date))

    try:
        req = urllib.request.Request(
            url,
            headers={"Accept": "application/json", "User-Agent": "VanguardStocksDashboard/1.0"},
        )
        with urllib.request.urlopen(req, timeout=3.0) as resp:
            if resp.status != 200:
                return None
            payload = json.loads(resp.read().decode("utf-8"))
            if isinstance(payload, dict) and payload.get("strikes"):
                return payload
    except Exception:
        return None
    return None


def _score_straddle_opportunity(
    spot: float,
    lot_size: int,
    ce_ltp: float,
    pe_ltp: float,
    iv: Optional[float],
    oi: int,
    volume: int,
    bid_ask_spread_pct: Optional[float],
    required_margin: Optional[float],
) -> Dict[str, Any]:
    """
    Transparent scoring model (0-100) for short straddle ranking.
    Weights:
    - Premium Yield (25 pts): Total premium / spot %
    - Implied Volatility (20 pts): Higher IV within healthy range
    - Liquidity (25 pts): Combined OI & Volume
    - Bid-Ask Spread Tightness (15 pts): Lower spread %
    - Margin Efficiency (15 pts): Max profit / margin when margin is provided
    """
    total_premium = ce_ltp + pe_ltp
    premium_pct = (total_premium / spot * 100.0) if spot > 0 else 0.0

    premium_score = min(25.0, (premium_pct / 6.0) * 25.0)
    iv_score = min(20.0, ((iv or 0.0) / 35.0) * 20.0) if iv is not None else 0.0

    liq_raw = min(1.0, (oi / 500000.0) * 0.6 + (volume / 50000.0) * 0.4)
    liquidity_score = liq_raw * 25.0

    if bid_ask_spread_pct is not None:
        spread_score = max(0.0, 15.0 * (1.0 - min(1.0, bid_ask_spread_pct / 3.0)))
    else:
        spread_score = 7.5

    max_profit = total_premium * lot_size
    if required_margin and required_margin > 0:
        rom_pct = (max_profit / required_margin) * 100.0
        margin_score = min(15.0, (rom_pct / 15.0) * 15.0)
    else:
        margin_score = 0.0

    total_score = round(premium_score + iv_score + liquidity_score + spread_score + margin_score, 1)
    return {
        "total_score": total_score,
        "factors": {
            "premium_yield_score": round(premium_score, 1),
            "iv_score": round(iv_score, 1),
            "liquidity_score": round(liquidity_score, 1),
            "spread_score": round(spread_score, 1),
            "margin_efficiency_score": round(margin_score, 1),
        },
    }


def get_short_straddle_opportunities(
    expiry_date: Optional[str] = None,
    force_refresh: bool = False,
) -> Dict[str, Any]:
    """
    Scans eligible Nifty 50 F&O stocks for ATM Short Straddle opportunities.
    Returns cached results within SCAN_CACHE_TTL_SECONDS unless force_refresh=True.
    If no live option-chain feed is available, returns an explicit unavailable status
    and verified contract reference specs without fabricating option prices.
    """
    cache_key = (expiry_date or "NEAR_MONTH").upper()
    now_ts = time.time()

    if not force_refresh:
        with _CACHE_LOCK:
            cached = _SCAN_CACHE.get(cache_key)
            if cached and (now_ts - cached["cached_at"]) < SCAN_CACHE_TTL_SECONDS:
                return cached["data"]

    live_stocks = get_all_live_stocks()
    if isinstance(live_stocks, dict) and "quotes" in live_stocks:
        stock_map = live_stocks.get("quotes") or {}
    elif isinstance(live_stocks, dict):
        stock_map = live_stocks
    else:
        stock_map = {s["ticker"]: s for s in live_stocks}
    cfg = get_futures_config()
    lot_sizes = cfg.get("lot_sizes", {})

    # Determine available NSE expiries from reference contract
    ref_spec = get_contract_spec("RELIANCE", float(stock_map.get("RELIANCE", {}).get("price") or 1378.0))
    available_expiries = ref_spec.get("available_expiries", [])
    selected_expiry = next(
        (e for e in available_expiries if expiry_date and e["expiry_date"] == expiry_date),
        available_expiries[0] if available_expiries else None,
    )
    target_expiry_date = selected_expiry["expiry_date"] if selected_expiry else ""
    target_expiry_fmt = selected_expiry["expiry_formatted"] if selected_expiry else ""

    opportunities: List[Dict[str, Any]] = []
    reference_contracts: List[Dict[str, Any]] = []
    has_live_chain = False

    for ticker in sorted(NSE_STOCK_TICKERS.keys()):
        lot_size = int(lot_sizes.get(ticker, 0))
        if lot_size <= 0:
            continue

        s_info = stock_map.get(ticker, {})
        spot = float(s_info.get("price") or 0.0)
        if spot <= 0:
            continue

        display_sym = NSE_DISPLAY_SYMBOLS.get(ticker, ticker)
        company_name = COMPANY_NAMES.get(ticker, display_sym)
        hv20 = _compute_hv20_once(ticker)

        reference_contracts.append({
            "ticker": ticker,
            "symbol": display_sym,
            "company_name": company_name,
            "spot_price": round(spot, 2),
            "change_pct": round(float(s_info.get("change_pct") or 0.0), 2),
            "lot_size": lot_size,
            "expiry_date": target_expiry_date,
            "expiry_formatted": target_expiry_fmt,
            "notional_value": round(spot * lot_size, 2),
            "hv20": hv20,
            "price_source": s_info.get("source", "MARKET_FEED"),
        })

        # Only attempt live option chain if external endpoint is configured
        chain = _fetch_external_option_chain(display_sym, target_expiry_date)
        if chain and isinstance(chain.get("strikes"), list):
            has_live_chain = True
            strikes = chain["strikes"]
            atm_row = min(strikes, key=lambda r: abs(float(r.get("strike", 0)) - spot))
            atm_strike = float(atm_row.get("strike", 0))
            ce_ltp = float(atm_row.get("ce_ltp") or 0.0)
            pe_ltp = float(atm_row.get("pe_ltp") or 0.0)
            ce_oi = int(atm_row.get("ce_oi") or 0)
            pe_oi = int(atm_row.get("pe_oi") or 0)
            ce_vol = int(atm_row.get("ce_volume") or 0)
            pe_vol = int(atm_row.get("pe_volume") or 0)
            ce_iv = atm_row.get("ce_iv")
            pe_iv = atm_row.get("pe_iv")
            req_margin = atm_row.get("required_margin")

            # Liquidity & validity filter: exclude illiquid or zero-quote contracts
            if ce_ltp <= 0 or pe_ltp <= 0 or (ce_oi + pe_oi) < 1000 or (ce_vol + pe_vol) < 50:
                continue

            total_premium = round(ce_ltp + pe_ltp, 2)
            upper_be = round(atm_strike + total_premium, 2)
            lower_be = round(atm_strike - total_premium, 2)
            max_profit = round(total_premium * lot_size, 2)

            ivs = [float(x) for x in (ce_iv, pe_iv) if x is not None and float(x) > 0]
            avg_iv = round(sum(ivs) / len(ivs), 2) if ivs else None
            spread_pct = atm_row.get("bid_ask_spread_pct")

            score_info = _score_straddle_opportunity(
                spot=spot,
                lot_size=lot_size,
                ce_ltp=ce_ltp,
                pe_ltp=pe_ltp,
                iv=avg_iv,
                oi=ce_oi + pe_oi,
                volume=ce_vol + pe_vol,
                bid_ask_spread_pct=float(spread_pct) if spread_pct is not None else None,
                required_margin=float(req_margin) if req_margin is not None else None,
            )

            opportunities.append({
                "ticker": ticker,
                "symbol": display_sym,
                "company_name": company_name,
                "spot_price": round(spot, 2),
                "atm_strike": atm_strike,
                "expiry_date": target_expiry_date,
                "expiry_formatted": target_expiry_fmt,
                "lot_size": lot_size,
                "ce_ltp": round(ce_ltp, 2),
                "pe_ltp": round(pe_ltp, 2),
                "total_premium": total_premium,
                "max_profit": max_profit,
                "max_loss_description": "Unlimited (upside) / Substantial (downside)",
                "upper_breakeven": upper_be,
                "lower_breakeven": lower_be,
                "required_margin": round(float(req_margin), 2) if req_margin is not None else None,
                "iv": avg_iv,
                "ce_iv": round(float(ce_iv), 2) if ce_iv is not None else None,
                "pe_iv": round(float(pe_iv), 2) if pe_iv is not None else None,
                "ce_oi": ce_oi,
                "pe_oi": pe_oi,
                "total_oi": ce_oi + pe_oi,
                "ce_volume": ce_vol,
                "pe_volume": pe_vol,
                "total_volume": ce_vol + pe_vol,
                "bid_ask_spread_pct": float(spread_pct) if spread_pct is not None else None,
                "hv20": hv20,
                "score": score_info["total_score"],
                "scoring_factors": score_info["factors"],
            })

    opportunities.sort(key=lambda x: x["score"], reverse=True)
    top_10 = opportunities[:10]

    now_ist = datetime.now(IST)
    result = {
        "live_option_chain_available": has_live_chain,
        "data_source": (
            "Live Option Chain API + NSE Contract Master"
            if has_live_chain
            else "Live Option Chain Unavailable (No OPTION_CHAIN_API_URL configured; Spot & NSE Contract Specs from Market Service)"
        ),
        "last_updated": now_ist.isoformat(),
        "last_updated_formatted": now_ist.strftime("%d %b %Y, %I:%M:%S %p IST"),
        "selected_expiry": target_expiry_date,
        "selected_expiry_formatted": target_expiry_fmt,
        "available_expiries": available_expiries,
        "eligible_count": len(reference_contracts),
        "opportunities": top_10,
        "reference_contracts": reference_contracts,
        "risk_warning": (
            "Short straddles carry potentially unlimited losses on the upside, substantial downside risk, "
            "and require significant SPAN + Exposure margin as well as E-4 physical delivery margin before expiry. "
            "Paper-trading and research only — no real orders are executed."
        ),
    }

    with _CACHE_LOCK:
        _SCAN_CACHE[cache_key] = {"cached_at": now_ts, "data": result}

    return result
