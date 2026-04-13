/**
 * Idle Yield — Deposit to Kamino Lend (API version, zero dependencies)
 *
 * Usage:
 *   bun deposit.ts --wallet <pubkey> --token USDC --amount 100
 *
 * Output (stdout JSON):
 *   { action, token, amount, reserve, apy_percent, tx }
 *
 * tx = base64 unsigned transaction. Hand to agent-token for signing + broadcast.
 */

const API = "https://api.kamino.finance";
const MAIN_MARKET = "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF";
const USDC_RESERVE = "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59";

function parseArgs() {
  const args = new Map<string, string>();
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--") && i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      args.set(argv[i].slice(2), argv[++i]);
    }
  }
  return args;
}

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

async function main() {
  const args = parseArgs();
  const wallet = args.get("wallet");
  const token = (args.get("token") || "USDC").toUpperCase();
  const amountStr = args.get("amount");

  if (!wallet) fail("Missing --wallet <pubkey>");
  if (token !== "USDC") fail("Only --token USDC is supported");
  if (!amountStr) fail("Missing --amount <number>");
  const amount = parseFloat(amountStr!);
  if (isNaN(amount) || amount <= 0) fail("--amount must be a positive number");

  // Get current APY
  console.error("Fetching reserve metrics...");
  const metricsRes = await fetch(`${API}/kamino-market/${MAIN_MARKET}/reserves/metrics`);
  if (!metricsRes.ok) fail(`Reserve metrics failed: ${metricsRes.status}`);
  const metrics = (await metricsRes.json()) as any[];
  const usdc = metrics.find((r: any) => r.reserve === USDC_RESERVE);
  const apyPercent = usdc ? parseFloat((parseFloat(usdc.supplyApy) * 100).toFixed(2)) : 0;

  // Build unsigned deposit tx
  console.error(`Depositing ${amount} USDC (APY: ${apyPercent}%)...`);
  const txRes = await fetch(`${API}/ktx/klend/deposit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      wallet,
      market: MAIN_MARKET,
      reserve: USDC_RESERVE,
      amount: String(amount),
    }),
  });

  if (!txRes.ok) {
    const err = await txRes.text();
    fail(`Deposit tx build failed (${txRes.status}): ${err}`);
  }

  const { transaction } = (await txRes.json()) as { transaction: string };

  console.log(JSON.stringify({
    action: "deposit",
    token,
    amount,
    reserve: USDC_RESERVE,
    apy_percent: apyPercent,
    tx: transaction,
  }, null, 2));
}

main().catch((err) => fail(`deposit failed: ${err.message || err}`));
