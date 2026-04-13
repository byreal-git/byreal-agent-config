/**
 * Kamino Credit — Repay a whitelisted debt asset (API version, zero dependencies)
 *
 * Usage:
 *   bun repay.ts --wallet <pubkey> --borrow-token SOL --amount 0.1
 *   bun repay.ts --wallet <pubkey> --borrow-token USDT --amount 100
 *   bun repay.ts --wallet <pubkey> --borrow-token CBBTC --all
 *
 * Output (stdout JSON):
 *   { action, token, amount, reserve, requested, tx }
 *
 * tx = base64 unsigned transaction. Hand to agent-token for signing + broadcast.
 */

import {
  ALLOWED_BORROW,
  API,
  MAIN_MARKET,
  buildCreditAccountSnapshot,
  deriveTokenPriceUsd,
  fail,
  fetchObligations,
  fetchReserveMetrics,
  getReserveMetric,
  parseArgs,
  parsePositiveAmount,
  requireArg,
  resolveAllowedToken,
  round,
} from "./common";

async function main() {
  const { args, flags } = parseArgs();
  const wallet = requireArg(args, "wallet", "Missing --wallet <pubkey>");
  const token = resolveAllowedToken(args.get("borrow-token"), "borrow-token", ALLOWED_BORROW, "SOL");
  const isAll = flags.has("all");
  const amountArg = args.get("amount");

  if (!isAll && !amountArg) fail("Missing --amount <number> or --all");
  if (isAll && amountArg) fail("Cannot use both --amount and --all");

  const metrics = await fetchReserveMetrics();
  const reserveMetric = getReserveMetric(metrics, token);
  const tokenPriceUsd = deriveTokenPriceUsd(reserveMetric);
  const obligations = await fetchObligations(wallet);
  const snapshot = buildCreditAccountSnapshot(obligations, metrics);

  let repayAmount = "";
  let reportedAmount = 0;
  let requested: number | "all" = "all";

  if (snapshot.debtAmount <= 0) {
    fail(`No supported debt found in Kamino credit account`);
  }
  if (!snapshot.borrowToken || snapshot.borrowToken.symbol !== token.symbol) {
    fail(
      `Supported credit account debt is ${snapshot.borrowToken?.symbol || "none"}; cannot repay ${token.symbol}`,
    );
  }

  if (isAll) {
    repayAmount = String(snapshot.debtAmount);
    reportedAmount = snapshot.debtAmount;
  } else {
    const amount = parsePositiveAmount(amountArg);
    if (amount > snapshot.debtAmount) {
      fail(`Requested repay amount ${amount} exceeds supported debt ${snapshot.debtAmount}`);
    }
    repayAmount = String(amount);
    reportedAmount = amount;
    requested = amount;
  }

  console.error(`Repaying ${reportedAmount} ${token.symbol} debt...`);
  const txResponse = await fetch(`${API}/ktx/klend/repay`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      wallet,
      market: MAIN_MARKET,
      reserve: token.reserve,
      amount: repayAmount,
    }),
  });

  if (!txResponse.ok) {
    const error = await txResponse.text();
    fail(`Repay tx build failed (${txResponse.status}): ${error}`);
  }

  const { transaction } = (await txResponse.json()) as { transaction: string };

  console.log(
    JSON.stringify(
      {
        action: "repay",
        token: token.symbol,
        amount: round(reportedAmount, token.decimals),
        reserve: token.reserve,
        requested,
        projected_ltv:
          snapshot.collateralValueUsd > 0 && tokenPriceUsd
            ? round(
                Math.max(snapshot.debtValueUsd - reportedAmount * tokenPriceUsd, 0) /
                  snapshot.collateralValueUsd,
                6,
              )
            : 0,
        tx: transaction,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => fail(`repay failed: ${error.message || error}`));
