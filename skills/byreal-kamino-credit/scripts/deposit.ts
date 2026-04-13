/**
 * Kamino Credit — Deposit USDC collateral (API version, zero dependencies)
 *
 * Usage:
 *   bun deposit.ts --wallet <pubkey> --token USDC --amount 100
 *
 * Output (stdout JSON):
 *   { action, token, amount, reserve, supply_apy, tx }
 *
 * tx = base64 unsigned transaction. Hand to agent-token for signing + broadcast.
 */

import {
  API,
  MAIN_MARKET,
  annualizedPercent,
  fail,
  fetchObligations,
  fetchReserveMetrics,
  getReserveMetric,
  parseArgs,
  parsePositiveAmount,
  requireSingleSupportedCreditObligation,
  requireArg,
  resolveToken,
} from "./common";

async function main() {
  const { args } = parseArgs();
  const wallet = requireArg(args, "wallet", "Missing --wallet <pubkey>");
  const token = resolveToken(args.get("token"), "token", "USDC");
  const amount = parsePositiveAmount(args.get("amount"));

  console.error("Fetching reserve metrics...");
  const metrics = await fetchReserveMetrics();
  const reserveMetric = getReserveMetric(metrics, token);
  const supplyApy = annualizedPercent(reserveMetric.supplyApy);
  const obligations = await fetchObligations(wallet);
  requireSingleSupportedCreditObligation(obligations);

  console.error(`Depositing ${amount} ${token.symbol} as Kamino collateral...`);
  const txResponse = await fetch(`${API}/ktx/klend/deposit`, {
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
    fail(`Deposit tx build failed (${txResponse.status}): ${error}`);
  }

  const { transaction } = (await txResponse.json()) as { transaction: string };

  console.log(
    JSON.stringify(
      {
        action: "deposit_collateral",
        token: token.symbol,
        amount,
        reserve: token.reserve,
        supply_apy: supplyApy,
        tx: transaction,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => fail(`deposit failed: ${error.message || error}`));
