/**
 * Idle Yield — Withdraw from Kamino Lend (API version, zero dependencies)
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

const API = "https://api.kamino.finance";
const MAIN_MARKET = "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF";
const USDC_RESERVE = "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDC_DECIMALS = 6;

function parseArgs() {
  const args = new Map<string, string>();
  const flags = new Set<string>();
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--all") {
      flags.add("all");
    } else if (argv[i].startsWith("--") && i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      args.set(argv[i].slice(2), argv[++i]);
    }
  }
  return { args, flags };
}

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

function parseRawAmount(value: unknown): bigint {
  try {
    if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
      return BigInt(value);
    }
  } catch {
    // Fall through to the zero default.
  }
  return 0n;
}

function rawToDecimalString(rawAmount: bigint, decimals: number): string {
  const scale = BigInt("1" + "0".repeat(decimals));
  const whole = rawAmount / scale;
  const fraction = rawAmount % scale;
  return `${whole}.${fraction.toString().padStart(decimals, "0")}`.replace(/\.?0+$/, "");
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

async function main() {
  const { args, flags } = parseArgs();
  const wallet = args.get("wallet");
  const token = (args.get("token") || "USDC").toUpperCase();
  const amountStr = args.get("amount");
  const isAll = flags.has("all");

  if (!wallet) fail("Missing --wallet <pubkey>");
  if (token !== "USDC") fail("Only --token USDC is supported");
  if (!isAll && !amountStr) fail("Missing --amount <number> or --all");
  if (isAll && amountStr) fail("Cannot use both --amount and --all");

  let amount: number | "all";
  if (isAll) {
    amount = "all";
  } else {
    amount = parseFloat(amountStr!);
    if (isNaN(amount) || amount <= 0) fail("--amount must be a positive number");
  }

  // For --all, we need to query current position to get the full amount
  let withdrawAmount: string;
  let reportedAmount: number;
  if (amount === "all") {
    console.error("Querying current position...");
    const oblRes = await fetch(
      `${API}/kamino-market/${MAIN_MARKET}/users/${wallet}/obligations`
    );
    if (!oblRes.ok) fail(`Obligations query failed: ${oblRes.status}`);
    const obligations = (await oblRes.json()) as any[];

    // refreshedStats.userTotalDeposit is the authoritative deposit value —
    // it properly converts cToken shares to underlying USD amounts.
    // Raw depositedAmount fields are cToken shares, NOT underlying token units.
    let totalDepositedUsd = 0;
    for (const obl of obligations) {
      const stats = obl?.refreshedStats;
      const userTotalDeposit = parseFloat(stats?.userTotalDeposit || "0");
      if (!isNaN(userTotalDeposit) && userTotalDeposit > 0) {
        totalDepositedUsd += userTotalDeposit;
        continue;
      }

      // Fallback: try documented deposits marketValue (already in USD)
      const documentedDeposits = asArray<any>(obl.deposits);
      for (const dep of documentedDeposits) {
        if (dep.mintAddress === USDC_MINT) {
          const marketValue = parseFloat(dep.marketValue || "0");
          if (!isNaN(marketValue) && marketValue > 0) {
            totalDepositedUsd += marketValue;
          }
        }
      }
    }

    if (totalDepositedUsd <= 0) fail("No USDC deposit found in Kamino Lend");
    // For USDC, USD value ≈ token amount (1 USDC ≈ $1)
    withdrawAmount = totalDepositedUsd.toFixed(USDC_DECIMALS).replace(/\.?0+$/, "");
    reportedAmount = totalDepositedUsd;
    console.error(`Withdrawing ALL USDC (${withdrawAmount})...`);
  } else {
    withdrawAmount = String(amount);
    reportedAmount = amount;
    console.error(`Withdrawing ${amount} USDC...`);
  }

  // Build unsigned withdraw tx
  const txRes = await fetch(`${API}/ktx/klend/withdraw`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      wallet,
      market: MAIN_MARKET,
      reserve: USDC_RESERVE,
      amount: withdrawAmount,
    }),
  });

  if (!txRes.ok) {
    const err = await txRes.text();
    fail(`Withdraw tx build failed (${txRes.status}): ${err}`);
  }

  const { transaction } = (await txRes.json()) as { transaction: string };

  console.log(JSON.stringify({
    action: "withdraw",
    token,
    amount: reportedAmount,
    reserve: USDC_RESERVE,
    requested: amount === "all" ? "all" : amount,
    tx: transaction,
  }, null, 2));
}

main().catch((err) => fail(`withdraw failed: ${err.message || err}`));
