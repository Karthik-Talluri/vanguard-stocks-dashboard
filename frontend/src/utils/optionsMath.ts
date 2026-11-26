/**
 * Black-Scholes-Merton (BSM) & NSE Stock Options Payoff Utilities
 * Used strictly for theoretical model estimates and user-entered option leg payoffs.
 */

export type OptionStrategyType =
  | "short_straddle"
  | "iron_butterfly"
  | "long_straddle"
  | "iron_condor";

export type OutlookType = "neutral" | "bullish" | "bearish";

export interface OptionLeg {
  id: string;
  label: string;
  type: "C" | "P";
  action: "BUY" | "SELL";
  strike: number;
  ltp: number;
  isUserEdited?: boolean;
}

export interface BsmGreeks {
  price: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
}

export const NSE_RISK_FREE_RATE = 0.065;

export function normCdf(x: number): number {
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.sqrt(2);
  const t = 1 / (1 + p * absX);
  const y =
    1 -
    (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX));
  return 0.5 * (1 + sign * y);
}

export function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

export function bsm(
  spot: number,
  strike: number,
  yearsToExpiry: number,
  rate: number,
  sigma: number,
  type: "C" | "P"
): BsmGreeks {
  if (yearsToExpiry <= 0.0001 || sigma <= 0.0001) {
    const intrinsic = type === "C" ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
    const delta =
      type === "C" ? (spot > strike ? 1 : 0) : spot < strike ? -1 : 0;
    return { price: intrinsic, delta, gamma: 0, theta: 0, vega: 0 };
  }
  const sqrtT = Math.sqrt(yearsToExpiry);
  const d1 =
    (Math.log(spot / strike) + (rate + 0.5 * sigma * sigma) * yearsToExpiry) /
    (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const df = Math.exp(-rate * yearsToExpiry);

  const price =
    type === "C"
      ? spot * normCdf(d1) - strike * df * normCdf(d2)
      : strike * df * normCdf(-d2) - spot * normCdf(-d1);
  const delta = type === "C" ? normCdf(d1) : normCdf(d1) - 1;
  const gamma = normPdf(d1) / (spot * sigma * sqrtT);
  const thetaAnnual =
    type === "C"
      ? -(spot * normPdf(d1) * sigma) / (2 * sqrtT) - rate * strike * df * normCdf(d2)
      : -(spot * normPdf(d1) * sigma) / (2 * sqrtT) + rate * strike * df * normCdf(-d2);
  const theta = thetaAnnual / 365;
  const vega = (spot * normPdf(d1) * sqrtT) / 100;

  return { price, delta, gamma, theta, vega };
}

export function getStrikeStep(spot: number): number {
  if (spot >= 5000) return 100;
  if (spot >= 2000) return 50;
  if (spot >= 1000) return 20;
  if (spot >= 400) return 10;
  return 5;
}

export function roundToStrikeStep(value: number, step: number): number {
  return Math.max(step, Math.round(value / step) * step);
}

/**
 * Computes valid exchange-listed Put & Call selling strikes for the Adaptive Short Strangle
 * based on spot price, market outlook, and the stock's actual strike interval.
 *
 * Rules (for standard F&O stocks >= ₹600):
 * - Neutral:  Put = Spot - 100, Call = Spot + 100
 * - Bullish:  Put = Spot - 50,  Call = Spot + 150
 * - Bearish:  Put = Spot - 150, Call = Spot + 50
 * For lower-priced stocks (< ₹600), distances scale proportionally so Put strikes remain positive & realistic.
 */
export function computeAdaptiveStrangleStrikes(
  spot: number,
  outlook: OutlookType
): {
  putStrike: number;
  callStrike: number;
  putDistance: number;
  callDistance: number;
  strikeStep: number;
  isScaled: boolean;
} {
  const strikeStep = getStrikeStep(spot);
  const rawOffsets: Record<OutlookType, { put: number; call: number }> = {
    neutral: { put: 100, call: 100 },
    bullish: { put: 50, call: 150 },
    bearish: { put: 150, call: 50 },
  };

  const isScaled = spot < 600;
  const scale = isScaled ? Math.max(0.15, spot / 1400) : 1;
  const targetPut = spot - rawOffsets[outlook].put * scale;
  const targetCall = spot + rawOffsets[outlook].call * scale;

  const putStrike = roundToStrikeStep(targetPut, strikeStep);
  const callStrike = Math.max(putStrike + strikeStep, roundToStrikeStep(targetCall, strikeStep));

  return {
    putStrike,
    callStrike,
    putDistance: Math.round(putStrike - spot),
    callDistance: Math.round(callStrike - spot),
    strikeStep,
    isScaled,
  };
}

export function buildStrategyLegs(
  strategy: OptionStrategyType,
  spot: number,
  atmStrike: number,
  dte: number,
  ivPct: number
): OptionLeg[] {
  const step = getStrikeStep(spot);
  const T = Math.max(1, dte) / 365;
  const sigma = Math.max(0.05, ivPct / 100);
  const wingDist = Math.max(
    step * 2,
    roundToStrikeStep(spot * sigma * Math.sqrt(T) * 1.05, step)
  );
  const innerDist = Math.max(
    step,
    roundToStrikeStep(spot * sigma * Math.sqrt(T) * 0.5, step)
  );

  const round2 = (v: number) => Math.max(0.05, Math.round(v * 20) / 20);

  if (strategy === "short_straddle") {
    return [
      {
        id: "atm_ce",
        label: "ATM Call",
        type: "C",
        action: "SELL",
        strike: atmStrike,
        ltp: round2(bsm(spot, atmStrike, T, NSE_RISK_FREE_RATE, sigma, "C").price),
      },
      {
        id: "atm_pe",
        label: "ATM Put",
        type: "P",
        action: "SELL",
        strike: atmStrike,
        ltp: round2(bsm(spot, atmStrike, T, NSE_RISK_FREE_RATE, sigma, "P").price),
      },
    ];
  }

  if (strategy === "long_straddle") {
    return [
      {
        id: "atm_ce",
        label: "ATM Call",
        type: "C",
        action: "BUY",
        strike: atmStrike,
        ltp: round2(bsm(spot, atmStrike, T, NSE_RISK_FREE_RATE, sigma, "C").price),
      },
      {
        id: "atm_pe",
        label: "ATM Put",
        type: "P",
        action: "BUY",
        strike: atmStrike,
        ltp: round2(bsm(spot, atmStrike, T, NSE_RISK_FREE_RATE, sigma, "P").price),
      },
    ];
  }

  if (strategy === "iron_condor") {
    const shortCeK = atmStrike + innerDist;
    const shortPeK = Math.max(step, atmStrike - innerDist);
    const longCeK = shortCeK + wingDist;
    const longPeK = Math.max(step, shortPeK - wingDist);
    return [
      {
        id: "atm_ce",
        label: "Short OTM Call",
        type: "C",
        action: "SELL",
        strike: shortCeK,
        ltp: round2(bsm(spot, shortCeK, T, NSE_RISK_FREE_RATE, sigma, "C").price),
      },
      {
        id: "atm_pe",
        label: "Short OTM Put",
        type: "P",
        action: "SELL",
        strike: shortPeK,
        ltp: round2(bsm(spot, shortPeK, T, NSE_RISK_FREE_RATE, sigma, "P").price),
      },
      {
        id: "hedge_ce",
        label: "Call Hedge",
        type: "C",
        action: "BUY",
        strike: longCeK,
        ltp: round2(bsm(spot, longCeK, T, NSE_RISK_FREE_RATE, sigma * 1.04, "C").price),
      },
      {
        id: "hedge_pe",
        label: "Put Hedge",
        type: "P",
        action: "BUY",
        strike: longPeK,
        ltp: round2(bsm(spot, longPeK, T, NSE_RISK_FREE_RATE, sigma * 1.06, "P").price),
      },
    ];
  }

  // Default: iron_butterfly (Hedged Short Straddle)
  const longCeK = atmStrike + wingDist;
  const longPeK = Math.max(step, atmStrike - wingDist);
  return [
    {
      id: "atm_ce",
      label: "ATM Call",
      type: "C",
      action: "SELL",
      strike: atmStrike,
      ltp: round2(bsm(spot, atmStrike, T, NSE_RISK_FREE_RATE, sigma, "C").price),
    },
    {
      id: "atm_pe",
      label: "ATM Put",
      type: "P",
      action: "SELL",
      strike: atmStrike,
      ltp: round2(bsm(spot, atmStrike, T, NSE_RISK_FREE_RATE, sigma, "P").price),
    },
    {
      id: "hedge_ce",
      label: "Call Hedge",
      type: "C",
      action: "BUY",
      strike: longCeK,
      ltp: round2(bsm(spot, longCeK, T, NSE_RISK_FREE_RATE, sigma * 1.04, "C").price),
    },
    {
      id: "hedge_pe",
      label: "Put Hedge",
      type: "P",
      action: "BUY",
      strike: longPeK,
      ltp: round2(bsm(spot, longPeK, T, NSE_RISK_FREE_RATE, sigma * 1.06, "P").price),
    },
  ];
}

export function calculateNseCharges(legs: OptionLeg[], qty: number): number {
  let brokerage = 0;
  let stt = 0;
  let txn = 0;
  let sebi = 0;
  let stamp = 0;
  legs.forEach((l) => {
    const val = l.ltp * qty;
    brokerage += 20;
    if (l.action === "SELL") stt += val * 0.0015;
    else stamp += val * 0.00003;
    txn += val * 0.0004;
    sebi += val * 0.000001;
  });
  const gst = (brokerage + txn + sebi) * 0.18;
  return Math.round(brokerage + stt + txn + sebi + stamp + gst);
}

export function expiryPayoffAt(price: number, legs: OptionLeg[], qty: number, charges: number): number {
  let pnl = 0;
  legs.forEach((l) => {
    const intrinsic = l.type === "C" ? Math.max(0, price - l.strike) : Math.max(0, l.strike - price);
    pnl += l.action === "SELL" ? (l.ltp - intrinsic) * qty : (intrinsic - l.ltp) * qty;
  });
  return pnl - charges;
}

export function bsmPayoffAt(
  price: number,
  legs: OptionLeg[],
  qty: number,
  yearsToExpiry: number,
  sigma: number,
  charges: number
): { pnl: number; delta: number; gamma: number; theta: number; vega: number } {
  let pnl = 0;
  let delta = 0;
  let gamma = 0;
  let theta = 0;
  let vega = 0;
  legs.forEach((l) => {
    const g = bsm(price, l.strike, yearsToExpiry, NSE_RISK_FREE_RATE, sigma, l.type);
    const mult = l.action === "SELL" ? -1 : 1;
    pnl += mult * (g.price - l.ltp) * qty;
    delta += mult * g.delta * qty;
    gamma += mult * g.gamma * qty;
    theta += mult * g.theta * qty;
    vega += mult * g.vega * qty;
  });
  return { pnl: pnl - charges, delta, gamma, theta, vega };
}

