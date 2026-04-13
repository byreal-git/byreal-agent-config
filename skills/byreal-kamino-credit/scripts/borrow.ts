/**
 * Kamino Credit — Borrow a whitelisted asset against deposited collateral (API version, zero dependencies)
 *
 * Usage:
 *   bun borrow.ts --wallet <pubkey> --borrow-token SOL --amount 0.1
 *   bun borrow.ts --wallet <pubkey> --borrow-token USDT --amount 100
 *   bun borrow.ts --wallet <pubkey> --borrow-token CBBTC --amount 0.001
 *
 * Output (stdout JSON):
 *   { action, token, amount, reserve, borrow_apr, max_ltv, tx }
 *
 * tx = base64 unsigned transaction. Hand to agent-token for signing + broadcast.
 */

import {
  ALLOWED_BORROW,
  API,
  DEFAULT_MAX_POST_BORROW_LTV,
  DEFAULT_MIN_HEALTH_FACTOR,
  MAIN_MARKET,
  annualizedPercent,
  buildCreditAccountSnapshot,
  deriveTokenPriceUsd,
  fail,
  fetchObligations,
  fetchReserveMetrics,
  getReserveMetric,
  parseArgs,
  parsePositiveAmount,
  parseThreshold,
  requireArg,
  resolveAllowedToken,
  round,
} from "./common";

async function main() {
  const { args } = parseArgs();
  const wallet = requireArg(args, "wallet", "Missing --wallet <pubkey>");
  const token = resolveAllowedToken(args.get("borrow-token"), "borrow-token", ALLOWED_BORROW, "SOL");
  const amount = parsePositiveAmount(args.get("amount"));
  const maxPostBorrowLtv = parseThreshold(
    args.get("max-post-borrow-ltv"),
    DEFAULT_MAX_POST_BORROW_LTV,
    "max-post-borrow-ltv",
  );
  const minHealthFactor = parseThreshold(
    args.get("min-health-factor"),
    DEFAULT_MIN_HEALTH_FACTOR,
    "min-health-factor",
  );

  console.error("Fetching reserve metrics...");
  const metrics = await fetchReserveMetrics();
  const reserveMetric = getReserveMetric(metrics, token);
  const borrowApr = annualizedPercent(reserveMetric.borrowApy);
  const maxLtv = round(Number(reserveMetric.maxLtv), 4);
  const obligations = await fetchObligations(wallet);
  const snapshot = buildCreditAccountSnapshot(obligations, metrics);
  const tokenPriceUsd = deriveTokenPriceUsd(reserveMetric);

  if (snapshot.collateralValueUsd <= 0) {
    fail("No supported USDC collateral found in Kamino credit account");
  }
  if (snapshot.borrowToken && snapshot.borrowToken.symbol !== token.symbol) {
    fail(
      `Supported credit account already has ${snapshot.borrowToken.symbol} debt; borrowing ${token.symbol} would create mixed debt`,
    );
  }
  if (!tokenPriceUsd || tokenPriceUsd <= 0) {
    fail(`Unable to derive current ${token.symbol} price from Kamino reserve metrics`);
  }

  const projectedDebtValueUsd = snapshot.debtValueUsd + amount * tokenPriceUsd;
  const projectedLtv = projectedDebtValueUsd / snapshot.collateralValueUsd;
  const projectedHealthFactor =
    projectedLtv > 0 && snapshot.liquidationLtv > 0 ? snapshot.liquidationLtv / projectedLtv : null;

  if (projectedLtv > maxPostBorrowLtv) {
    fail(
      `Projected LTV ${round(projectedLtv, 6)} exceeds allowed max ${round(maxPostBorrowLtv, 6)}`,
    );
  }
  if (projectedHealthFactor !== null && projectedHealthFactor < minHealthFactor) {
    fail(
      `Projected health factor ${round(projectedHealthFactor, 4)} below minimum ${round(minHealthFactor, 4)}`,
    );
  }

  console.error(`Building borrow for ${amount} ${token.symbol}...`);
  const txResponse = await fetch(`${API}/ktx/klend/borrow`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      wallet,
      market: MAIN_MARKET,
      reserve: token.reserve,
      amount: String(amount),
    }),
  });

  if (!txResponse.ok) {
    const error = await txResponse.text();
    fail(`Borrow tx build failed (${txResponse.status}): ${error}`);
  }

  const { transaction } = (await txResponse.json()) as { transaction: string };

  console.log(
    JSON.stringify(
      {
        action: "borrow",
        token: token.symbol,
        amount,
        reserve: token.reserve,
        borrow_apr: borrowApr,
        max_ltv: maxLtv,
        projected_ltv: round(projectedLtv, 6),
        projected_health_factor:
          projectedHealthFactor === null ? null : round(projectedHealthFactor, 4),
        tx: transaction,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => fail(`borrow failed: ${error.message || error}`));
