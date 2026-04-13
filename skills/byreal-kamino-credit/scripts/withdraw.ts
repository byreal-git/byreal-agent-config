/**
 * Kamino Credit — Withdraw USDC collateral (API version, zero dependencies)
 *
 * Usage:
 *   bun withdraw.ts --wallet <pubkey> --token USDC --amount 50
 *   bun withdraw.ts --wallet <pubkey> --token USDC --all
 *
 * Output (stdout JSON):
 *   { action, token, amount, reserve, requested, tx }
 *
 * tx = base64 unsigned transaction. Hand to agent-token for signing + broadcast.
 */

import {
  API,
  DEFAULT_MAX_POST_BORROW_LTV,
  DEFAULT_MIN_HEALTH_FACTOR,
  MAIN_MARKET,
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
  resolveToken,
} from "./common";

async function main() {
  const { args, flags } = parseArgs();
  const wallet = requireArg(args, "wallet", "Missing --wallet <pubkey>");
  const token = resolveToken(args.get("token"), "token", "USDC");
  const isAll = flags.has("all");
  const amountArg = args.get("amount");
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

  if (!isAll && !amountArg) fail("Missing --amount <number> or --all");
  if (isAll && amountArg) fail("Cannot use both --amount and --all");

  const metrics = await fetchReserveMetrics();
  const reserveMetric = getReserveMetric(metrics, token);
  const tokenPriceUsd = deriveTokenPriceUsd(reserveMetric);
  const obligations = await fetchObligations(wallet);
  const snapshot = buildCreditAccountSnapshot(obligations, metrics);

  let withdrawAmount = "";
  let reportedAmount = 0;
  let requested: number | "all" = "all";

  if (snapshot.collateralAmount <= 0) {
    fail(`No ${token.symbol} collateral found in Kamino credit account`);
  }

  if (isAll) {
    withdrawAmount = String(snapshot.collateralAmount);
    reportedAmount = snapshot.collateralAmount;
  } else {
    const amount = parsePositiveAmount(amountArg);
    if (amount > snapshot.collateralAmount) {
      fail(
        `Requested withdraw amount ${amount} exceeds supported collateral ${snapshot.collateralAmount}`,
      );
    }
    withdrawAmount = String(amount);
    reportedAmount = amount;
    requested = amount;
  }

  if (snapshot.debtValueUsd > 0) {
    const withdrawValueUsd = reportedAmount * (tokenPriceUsd || 1);
    const projectedCollateralUsd = snapshot.collateralValueUsd - withdrawValueUsd;
    if (projectedCollateralUsd <= 0) {
      fail(
        `Cannot withdraw collateral while supported ${snapshot.borrowToken?.symbol || "debt"} remains outstanding`,
      );
    }

    const projectedLtv = snapshot.debtValueUsd / projectedCollateralUsd;
    const projectedHealthFactor =
      projectedLtv > 0 && snapshot.liquidationLtv > 0
        ? snapshot.liquidationLtv / projectedLtv
        : null;

    if (projectedLtv > maxPostBorrowLtv) {
      fail(
        `Projected LTV ${projectedLtv.toFixed(6)} exceeds allowed max ${maxPostBorrowLtv.toFixed(6)}`,
      );
    }
    if (projectedHealthFactor !== null && projectedHealthFactor < minHealthFactor) {
      fail(
        `Projected health factor ${projectedHealthFactor.toFixed(4)} below minimum ${minHealthFactor.toFixed(4)}`,
      );
    }
  }

  console.error(`Withdrawing ${reportedAmount} ${token.symbol} collateral...`);
  const txResponse = await fetch(`${API}/ktx/klend/withdraw`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      wallet,
      market: MAIN_MARKET,
      reserve: token.reserve,
      amount: withdrawAmount,
    }),
  });

  if (!txResponse.ok) {
    const error = await txResponse.text();
    fail(`Withdraw tx build failed (${txResponse.status}): ${error}`);
  }

  const { transaction } = (await txResponse.json()) as { transaction: string };

  console.log(
    JSON.stringify(
      {
        action: "withdraw_collateral",
        token: token.symbol,
        amount: Number(reportedAmount.toFixed(token.decimals)),
        reserve: token.reserve,
        requested,
        projected_ltv:
          snapshot.debtValueUsd > 0
            ? Number(
                (
                  snapshot.debtValueUsd /
                  Math.max(snapshot.collateralValueUsd - reportedAmount * (tokenPriceUsd || 1), 1e-12)
                ).toFixed(6),
              )
            : 0,
        tx: transaction,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => fail(`withdraw failed: ${error.message || error}`));
