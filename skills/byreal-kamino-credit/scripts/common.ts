export const API = "https://api.kamino.finance";
export const MAIN_MARKET = "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF";
export const EMPTY_RESERVE = "11111111111111111111111111111111";

export const TOKENS = {
  USDC: {
    symbol: "USDC",
    reserve: "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59",
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    decimals: 6,
  },
  SOL: {
    symbol: "SOL",
    reserve: "d4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q",
    mint: "So11111111111111111111111111111111111111112",
    decimals: 9,
  },
  USDT: {
    symbol: "USDT",
    reserve: "H3t6qZ1JkguCNTi9uzVKqQ7dvt2cum4XiXWom6Gn5e5S",
    mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    decimals: 6,
  },
  CBBTC: {
    symbol: "cbBTC",
    reserve: "37Jk2zkz23vkAYBT66HM2gaqJuNg2nYLsCreQAVt5MWK",
    mint: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
    decimals: 8,
  },
} as const;

export const ALLOWED_COLLATERAL = ["USDC"] as const;
export const ALLOWED_BORROW = ["SOL", "USDT", "CBBTC"] as const;

export const DEFAULT_MAX_POST_BORROW_LTV = 0.30;
export const DEFAULT_MIN_HEALTH_FACTOR = 1.50;

export type TokenSymbol = keyof typeof TOKENS;
export type SupportedCollateralTokenSymbol = (typeof ALLOWED_COLLATERAL)[number];
export type SupportedBorrowTokenSymbol = (typeof ALLOWED_BORROW)[number];
export type TokenConfig = (typeof TOKENS)[TokenSymbol];

export type ParsedArgs = {
  args: Map<string, string>;
  flags: Set<string>;
};

export type ReserveMetric = {
  reserve: string;
  liquidityToken: string;
  liquidityTokenMint: string;
  maxLtv: string;
  borrowApy: string;
  supplyApy: string;
  totalSupply: string;
  totalBorrow: string;
  totalBorrowUsd: string;
  totalSupplyUsd: string;
};

export type TokenExposure = {
  amount: number;
  valueUsd: number;
};

export type AggregatedStats = {
  totalDepositUsd: number;
  totalBorrowUsd: number;
  netAccountValueUsd: number;
  loanToValue: number;
  liquidationLtv: number;
  borrowUtilization: number;
  healthFactor: number | null;
};

export type CreditAccountSnapshot = {
  matchedObligationsCount: number;
  collateralAmount: number;
  collateralValueUsd: number;
  borrowToken: TokenConfig | null;
  debtAmount: number;
  debtValueUsd: number;
  liquidationLtv: number;
  borrowUtilization: number;
  healthFactor: number | null;
  loanToValue: number;
  netAccountValueUsd: number;
  obligationStale: boolean | null;
  obligationLastUpdateSlot: number | null;
  obligationPriceStatus: number | null;
};

export function parseArgs(argv = process.argv.slice(2)): ParsedArgs {
  const args = new Map<string, string>();
  const flags = new Set<string>();

  for (let i = 0; i < argv.length; i++) {
    const current = argv[i];
    if (!current.startsWith("--")) continue;

    if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      args.set(current.slice(2), argv[++i]);
      continue;
    }

    flags.add(current.slice(2));
  }

  return { args, flags };
}

export function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

export function requireArg(args: Map<string, string>, key: string, message: string): string {
  const value = args.get(key);
  if (!value) fail(message);
  return value;
}

export function resolveToken(
  value: string | undefined,
  keyName: string,
  expected: TokenSymbol,
): TokenConfig {
  const normalized = (value || expected).toUpperCase();
  if (normalized !== expected) {
    fail(`Only --${keyName} ${expected} is supported`);
  }
  return TOKENS[expected];
}

export function resolveAllowedToken(
  value: string | undefined,
  keyName: string,
  allowed: readonly TokenSymbol[],
  fallback?: TokenSymbol,
): TokenConfig {
  const normalized = (value || fallback || "").toUpperCase();
  if (!normalized) {
    fail(`Missing --${keyName} <token>`);
  }
  if (!allowed.includes(normalized as TokenSymbol)) {
    fail(`Only --${keyName} ${allowed.map((token) => TOKENS[token].symbol).join(", ")} is supported`);
  }
  return TOKENS[normalized as TokenSymbol];
}

export function parsePositiveAmount(value: string | undefined, keyName = "amount"): number {
  if (!value) fail(`Missing --${keyName} <number>`);
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) {
    fail(`--${keyName} must be a positive number`);
  }
  return amount;
}

export function parseThreshold(
  value: string | undefined,
  defaultValue: number,
  keyName: string,
): number {
  if (!value) return defaultValue;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    fail(`--${keyName} must be a positive number`);
  }
  return parsed;
}

export function parseFiniteNumber(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export function parseRawAmount(value: unknown): bigint {
  try {
    if (
      (typeof value === "string" && /^\d+$/.test(value)) ||
      typeof value === "number" ||
      typeof value === "bigint"
    ) {
      return BigInt(value);
    }
  } catch {
    // Fall through to the zero default.
  }
  return 0n;
}

export function rawToDecimal(rawAmount: bigint, decimals: number): number {
  const scale = BigInt("1" + "0".repeat(decimals));
  const whole = rawAmount / scale;
  const fraction = rawAmount % scale;
  const formatted = `${whole}.${fraction.toString().padStart(decimals, "0")}`;
  return Number(formatted);
}

export function rawToDecimalString(rawAmount: bigint, decimals: number): string {
  const scale = BigInt("1" + "0".repeat(decimals));
  const whole = rawAmount / scale;
  const fraction = rawAmount % scale;
  return `${whole}.${fraction.toString().padStart(decimals, "0")}`.replace(/\.?0+$/, "");
}

export function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export function round(value: number, digits = 4): number {
  return Number(value.toFixed(digits));
}

export async function fetchReserveMetrics(): Promise<ReserveMetric[]> {
  const response = await fetch(`${API}/kamino-market/${MAIN_MARKET}/reserves/metrics`);
  if (!response.ok) fail(`Reserve metrics failed: ${response.status}`);
  return (await response.json()) as ReserveMetric[];
}

export async function fetchObligations(wallet: string): Promise<any[]> {
  const response = await fetch(`${API}/kamino-market/${MAIN_MARKET}/users/${wallet}/obligations`);
  if (!response.ok) fail(`Obligations query failed: ${response.status}`);
  return (await response.json()) as any[];
}

export function getReserveMetric(metrics: ReserveMetric[], token: TokenConfig): ReserveMetric {
  const metric = metrics.find(
    (entry) => entry.reserve === token.reserve || entry.liquidityTokenMint === token.mint,
  );
  if (!metric) fail(`Reserve metrics missing for ${token.symbol}`);
  return metric;
}

export function annualizedPercent(decimalRate: unknown): number {
  return round(parseFiniteNumber(decimalRate) * 100, 2);
}

export function deriveTokenPriceUsd(metric: ReserveMetric): number | null {
  const totalSupply = parseFiniteNumber(metric.totalSupply);
  const totalSupplyUsd = parseFiniteNumber(metric.totalSupplyUsd);
  if (totalSupply > 0 && totalSupplyUsd > 0) {
    return totalSupplyUsd / totalSupply;
  }

  const totalBorrow = parseFiniteNumber(metric.totalBorrow);
  const totalBorrowUsd = parseFiniteNumber(metric.totalBorrowUsd);
  if (totalBorrow > 0 && totalBorrowUsd > 0) {
    return totalBorrowUsd / totalBorrow;
  }

  return null;
}

function exposureMatchesToken(entry: any, token: TokenConfig): boolean {
  return (
    entry?.mintAddress === token.mint ||
    entry?.liquidityTokenMint === token.mint ||
    entry?.reserve === token.reserve ||
    entry?.reserveAddress === token.reserve ||
    entry?.depositReserve === token.reserve ||
    entry?.borrowReserve === token.reserve
  );
}

function obligationHasExposure(obligation: any, token: TokenConfig, kind: "deposit" | "borrow"): boolean {
  const documented = asArray<any>(kind === "deposit" ? obligation?.deposits : obligation?.borrows);
  if (documented.some((entry) => exposureMatchesToken(entry, token))) return true;

  const nested = asArray<any>(kind === "deposit" ? obligation?.state?.deposits : obligation?.state?.borrows);
  return nested.some((entry) => exposureMatchesToken(entry, token));
}

function entryHasNonzeroExposure(entry: any): boolean {
  const rawCandidates = [
    entry?.amount,
    entry?.depositedAmount,
    entry?.borrowedAmount,
    entry?.borrowedAmountOutsideElevationGroups,
    entry?.borrowAmount,
    entry?.principalAmount,
    entry?.marketValueSf,
  ];

  for (const candidate of rawCandidates) {
    if (parseRawAmount(candidate) > 0n) return true;
  }

  const uiCandidates = [
    entry?.uiAmount,
    entry?.amountDecimal,
    entry?.tokenAmount,
    entry?.depositedAmountDecimal,
    entry?.borrowedAmountDecimal,
    entry?.marketValue,
    entry?.marketValueUsd,
    entry?.valueUsd,
    entry?.usdValue,
  ];

  return uiCandidates.some((candidate) => parseFiniteNumber(candidate) > 0);
}

function obligationHasUnsupportedExposure(obligation: any): boolean {
  const documentedDeposits = asArray<any>(obligation?.deposits);
  for (const entry of documentedDeposits) {
    if (ALLOWED_COLLATERAL.some((token) => entry?.mintAddress === TOKENS[token].mint)) continue;
    if (entryHasNonzeroExposure(entry)) return true;
  }

  const nestedDeposits = asArray<any>(obligation?.state?.deposits);
  for (const entry of nestedDeposits) {
    const reserve = entry?.depositReserve || entry?.reserveAddress || entry?.reserve;
    if (
      !reserve ||
      reserve === EMPTY_RESERVE ||
      ALLOWED_COLLATERAL.some((token) => reserve === TOKENS[token].reserve)
    ) continue;
    if (entryHasNonzeroExposure(entry)) return true;
  }

  const documentedBorrows = asArray<any>(obligation?.borrows);
  for (const entry of documentedBorrows) {
    if (ALLOWED_BORROW.some((token) => entry?.mintAddress === TOKENS[token].mint)) continue;
    if (entryHasNonzeroExposure(entry)) return true;
  }

  const nestedBorrows = asArray<any>(obligation?.state?.borrows);
  for (const entry of nestedBorrows) {
    const reserve = entry?.borrowReserve || entry?.reserveAddress || entry?.reserve;
    if (
      !reserve ||
      reserve === EMPTY_RESERVE ||
      ALLOWED_BORROW.some((token) => reserve === TOKENS[token].reserve)
    ) continue;
    if (entryHasNonzeroExposure(entry)) return true;
  }

  return false;
}

function amountFromEntry(entry: any, token: TokenConfig): number {
  const rawCandidates = [
    entry?.amount,
    entry?.depositedAmount,
    entry?.borrowedAmount,
    entry?.borrowedAmountOutsideElevationGroups,
    entry?.borrowAmount,
    entry?.principalAmount,
  ];

  for (const candidate of rawCandidates) {
    const raw = parseRawAmount(candidate);
    if (raw > 0n) return rawToDecimal(raw, token.decimals);
  }

  const uiCandidates = [
    entry?.uiAmount,
    entry?.amountDecimal,
    entry?.tokenAmount,
    entry?.depositedAmountDecimal,
    entry?.borrowedAmountDecimal,
  ];

  for (const candidate of uiCandidates) {
    const numeric = parseFiniteNumber(candidate);
    if (numeric > 0) return numeric;
  }

  return 0;
}

function valueUsdFromEntry(entry: any): number {
  const candidates = [
    entry?.marketValue,
    entry?.marketValueUsd,
    entry?.valueUsd,
    entry?.usdValue,
  ];

  for (const candidate of candidates) {
    const numeric = parseFiniteNumber(candidate);
    if (numeric > 0) return numeric;
  }

  return 0;
}

export function sumTokenExposure(
  obligations: any[],
  token: TokenConfig,
  kind: "deposit" | "borrow",
  fallbackPriceUsd?: number | null,
): TokenExposure {
  let totalAmount = 0;
  let totalValueUsd = 0;

  for (const obligation of obligations) {
    let hasDocumentedMatch = false;
    const documented = asArray<any>(kind === "deposit" ? obligation?.deposits : obligation?.borrows);
    for (const entry of documented) {
      if (!exposureMatchesToken(entry, token)) continue;
      hasDocumentedMatch = true;
      totalAmount += amountFromEntry(entry, token);
      totalValueUsd += valueUsdFromEntry(entry);
    }

    if (hasDocumentedMatch) continue;

    const nested = asArray<any>(kind === "deposit" ? obligation?.state?.deposits : obligation?.state?.borrows);
    for (const entry of nested) {
      if (!exposureMatchesToken(entry, token)) continue;
      totalAmount += amountFromEntry(entry, token);
      totalValueUsd += valueUsdFromEntry(entry);
    }
  }

  if (totalValueUsd <= 0 && totalAmount > 0 && fallbackPriceUsd && fallbackPriceUsd > 0) {
    totalValueUsd = totalAmount * fallbackPriceUsd;
  }

  return { amount: totalAmount, valueUsd: totalValueUsd };
}

export function selectSupportedCreditObligations(obligations: any[]): any[] {
  return obligations.filter(
    (obligation) =>
      ALLOWED_COLLATERAL.some((token) => obligationHasExposure(obligation, TOKENS[token], "deposit")) ||
      ALLOWED_BORROW.some((token) => obligationHasExposure(obligation, TOKENS[token], "borrow")),
  );
}

export function requireSingleSupportedCreditObligation(obligations: any[]): any[] {
  const matched = selectSupportedCreditObligations(obligations);
  if (matched.length > 1) {
    fail("Multiple supported Kamino credit obligations found; manual review required");
  }
  if (matched.length === 1 && obligationHasUnsupportedExposure(matched[0])) {
    fail("Matched Kamino credit obligation includes unsupported collateral or debt assets; manual review required");
  }
  return matched;
}

export function aggregateStats(obligations: any[]): AggregatedStats {
  let totalDepositUsd = 0;
  let totalBorrowUsd = 0;
  let netAccountValueUsd = 0;
  let liquidationThresholdUsd = 0;
  let borrowUtilizationWeighted = 0;
  let borrowUtilizationWeight = 0;

  for (const obligation of obligations) {
    const stats = obligation?.refreshedStats || {};
    const depositUsd = parseFiniteNumber(stats.userTotalDeposit);
    const borrowUsd = parseFiniteNumber(stats.userTotalBorrow);
    const netValueUsd = parseFiniteNumber(stats.netAccountValue);
    const liquidationLtv = parseFiniteNumber(stats.liquidationLtv);
    const borrowUtilization = parseFiniteNumber(stats.borrowUtilization);

    totalDepositUsd += depositUsd;
    totalBorrowUsd += borrowUsd;
    netAccountValueUsd += netValueUsd;
    liquidationThresholdUsd += depositUsd * liquidationLtv;

    if (borrowUsd > 0 && borrowUtilization > 0) {
      borrowUtilizationWeighted += borrowUsd * borrowUtilization;
      borrowUtilizationWeight += borrowUsd;
    }
  }

  const loanToValue = totalDepositUsd > 0 ? totalBorrowUsd / totalDepositUsd : 0;
  const aggregatedLiquidationLtv =
    totalDepositUsd > 0 ? liquidationThresholdUsd / totalDepositUsd : 0;
  const healthFactor =
    loanToValue > 0 && aggregatedLiquidationLtv > 0
      ? aggregatedLiquidationLtv / loanToValue
      : null;

  return {
    totalDepositUsd,
    totalBorrowUsd,
    netAccountValueUsd,
    loanToValue,
    liquidationLtv: aggregatedLiquidationLtv,
    borrowUtilization:
      borrowUtilizationWeight > 0 ? borrowUtilizationWeighted / borrowUtilizationWeight : 0,
    healthFactor,
  };
}

export function buildCreditAccountSnapshot(
  obligations: any[],
  metrics: ReserveMetric[],
): CreditAccountSnapshot {
  const matchedObligations = requireSingleSupportedCreditObligation(obligations);
  const usdcMetric = getReserveMetric(metrics, TOKENS.USDC);
  const usdcPriceUsd = deriveTokenPriceUsd(usdcMetric) || 1;
  const collateral = sumTokenExposure(matchedObligations, TOKENS.USDC, "deposit", usdcPriceUsd);
  const stats = aggregateStats(matchedObligations);
  const primaryObligation = matchedObligations[0];
  const supportedBorrowExposures = ALLOWED_BORROW.map((token) => {
    const config = TOKENS[token];
    const metric = getReserveMetric(metrics, config);
    const priceUsd = deriveTokenPriceUsd(metric) || 0;
    const exposure = sumTokenExposure(matchedObligations, config, "borrow", priceUsd);
    return { token: config, priceUsd, exposure };
  }).filter(({ exposure }) => exposure.amount > 0 || exposure.valueUsd > 0);

  if (supportedBorrowExposures.length > 1) {
    fail("Matched Kamino credit obligation contains multiple supported borrow assets; manual review required");
  }

  const activeBorrow = supportedBorrowExposures[0] || null;

  // refreshedStats.userTotalDeposit is the authoritative deposit value —
  // it properly converts cToken shares to underlying amounts.
  // sumTokenExposure reads depositedAmount (cToken shares) and misinterprets
  // them as raw token units, producing an incorrect collateral.amount.
  const collateralValueUsd =
    stats.totalDepositUsd > 0
      ? stats.totalDepositUsd
      : collateral.valueUsd > 0
        ? collateral.valueUsd
        : 0;
  const correctedCollateralAmount =
    collateralValueUsd > 0 ? collateralValueUsd / usdcPriceUsd : 0;
  // Same as deposits: borrowedAmount in the API is borrow shares, not actual
  // token amounts. Use refreshedStats.userTotalBorrow as authoritative source.
  const borrowPriceUsd = activeBorrow?.priceUsd || 0;
  const debtValueUsd =
    stats.totalBorrowUsd > 0
      ? stats.totalBorrowUsd
      : activeBorrow?.exposure.valueUsd && activeBorrow.exposure.valueUsd > 0
        ? activeBorrow.exposure.valueUsd
        : 0;
  const correctedDebtAmount =
    debtValueUsd > 0 && borrowPriceUsd > 0 ? debtValueUsd / borrowPriceUsd : 0;
  const loanToValue = collateralValueUsd > 0 ? debtValueUsd / collateralValueUsd : 0;
  const liquidationLtv = stats.liquidationLtv > 0 ? stats.liquidationLtv : 0;
  const healthFactor =
    loanToValue > 0 && liquidationLtv > 0 ? liquidationLtv / loanToValue : null;

  return {
    matchedObligationsCount: matchedObligations.length,
    collateralAmount: correctedCollateralAmount,
    collateralValueUsd,
    borrowToken: activeBorrow?.token || null,
    debtAmount: correctedDebtAmount,
    debtValueUsd,
    liquidationLtv,
    borrowUtilization: stats.borrowUtilization,
    healthFactor,
    loanToValue,
    netAccountValueUsd: Math.max(collateralValueUsd - debtValueUsd, 0),
    obligationStale:
      typeof primaryObligation?.state?.lastUpdate?.stale === "number"
        ? primaryObligation.state.lastUpdate.stale !== 0
        : null,
    obligationLastUpdateSlot: parseFiniteNumber(primaryObligation?.state?.lastUpdate?.slot) || null,
    obligationPriceStatus:
      parseFiniteNumber(primaryObligation?.state?.lastUpdate?.priceStatus) || null,
  };
}
