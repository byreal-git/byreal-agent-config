/**
 * Kamino Credit — Account status (API version, zero dependencies)
 *
 * Usage:
 *   bun status.ts --wallet <pubkey>
 *
 * Output (stdout JSON):
 *   {
 *     account_found,
 *     collateral_token,
 *     collateral_amount,
 *     collateral_value_usd,
 *     allowed_borrow_tokens,
 *     borrow_token,
 *     debt_amount,
 *     debt_value_usd,
 *     supply_apy,
 *     borrow_apr,
 *     ltv,
 *     liquidation_ltv,
 *     health_factor,
 *     borrow_utilization,
 *     net_account_value_usd,
 *     obligations_count
 *   }
 */

import {
  ALLOWED_BORROW,
  TOKENS,
  annualizedPercent,
  buildCreditAccountSnapshot,
  getReserveMetric,
  fail,
  fetchObligations,
  fetchReserveMetrics,
  parseArgs,
  requireArg,
  round,
} from "./common";

async function main() {
  const { args } = parseArgs();
  const wallet = requireArg(args, "wallet", "Missing --wallet <pubkey>");

  console.error("Fetching reserve metrics...");
  const metrics = await fetchReserveMetrics();
  const fetchedAt = new Date().toISOString();
  const usdcMetric = getReserveMetric(metrics, TOKENS.USDC);

  const supplyApy = annualizedPercent(usdcMetric.supplyApy);

  console.error("Fetching user obligations...");
  const obligations = await fetchObligations(wallet);
  const snapshot = buildCreditAccountSnapshot(obligations, metrics);
  const borrowMetric = snapshot.borrowToken ? getReserveMetric(metrics, snapshot.borrowToken) : null;
  const borrowApr = borrowMetric ? annualizedPercent(borrowMetric.borrowApy) : null;
  const debtDecimals = snapshot.borrowToken?.decimals || 9;
  const accountFound =
    snapshot.collateralAmount > 0 ||
    snapshot.collateralValueUsd > 0 ||
    snapshot.debtAmount > 0 ||
    snapshot.debtValueUsd > 0;

  console.log(
    JSON.stringify(
      {
        account_found: accountFound,
        collateral_token: TOKENS.USDC.symbol,
        matched_obligations_count: snapshot.matchedObligationsCount,
        collateral_amount: round(snapshot.collateralAmount, 6),
        collateral_value_usd: round(snapshot.collateralValueUsd, 4),
        allowed_borrow_tokens: ALLOWED_BORROW.map((token) => TOKENS[token].symbol),
        borrow_token: snapshot.borrowToken?.symbol || null,
        debt_amount: round(snapshot.debtAmount, debtDecimals),
        debt_value_usd: round(snapshot.debtValueUsd, 4),
        supply_apy: supplyApy,
        borrow_apr: borrowApr,
        ltv: round(snapshot.loanToValue, 6),
        liquidation_ltv: round(snapshot.liquidationLtv, 6),
        health_factor: snapshot.healthFactor === null ? null : round(snapshot.healthFactor, 4),
        borrow_utilization: round(snapshot.borrowUtilization, 6),
        net_account_value_usd: round(snapshot.netAccountValueUsd, 4),
        obligation_stale: snapshot.obligationStale,
        obligation_last_update_slot: snapshot.obligationLastUpdateSlot,
        obligation_price_status: snapshot.obligationPriceStatus,
        metrics_fetched_at: fetchedAt,
        obligations_count: obligations.length,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => fail(`status failed: ${error.message || error}`));
