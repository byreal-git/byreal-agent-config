/**
 * Idle Yield — Check Kamino Lend position status (API version, zero dependencies)
 *
 * Usage:
 *   bun status.ts --wallet <pubkey>
 *
 * Output (stdout JSON):
 *   { positions: [{ token, deposited_value, apy_percent }] }
 */

const API = "https://api.kamino.finance";
const MAIN_MARKET = "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF";
const USDC_RESERVE = "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDC_DECIMALS = 6;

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

function rawToDecimal(rawAmount: bigint, decimals: number): number {
  const scale = BigInt("1" + "0".repeat(decimals));
  const whole = rawAmount / scale;
  const fraction = rawAmount % scale;
  const formatted = `${whole}.${fraction.toString().padStart(decimals, "0")}`;
  return parseFloat(formatted);
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

async function main() {
  const args = new Map<string, string>();
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--") && i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      args.set(argv[i].slice(2), argv[++i]);
    }
  }

  const wallet = args.get("wallet");
  if (!wallet) fail("Missing --wallet <pubkey>");

  // Fetch reserve metrics for APY
  console.error("Fetching reserve metrics...");
  const metricsRes = await fetch(`${API}/kamino-market/${MAIN_MARKET}/reserves/metrics`);
  if (!metricsRes.ok) fail(`Reserve metrics failed: ${metricsRes.status}`);
  const metrics = (await metricsRes.json()) as any[];
  const usdcReserve = metrics.find((r: any) => r.reserve === USDC_RESERVE);
  const apyPercent = usdcReserve ? parseFloat((parseFloat(usdcReserve.supplyApy) * 100).toFixed(2)) : 0;

  // Fetch user obligations
  console.error("Fetching user obligations...");
  const oblRes = await fetch(
    `${API}/kamino-market/${MAIN_MARKET}/users/${wallet}/obligations`
  );
  if (!oblRes.ok) fail(`Obligations query failed: ${oblRes.status}`);
  const obligations = (await oblRes.json()) as any[];

  if (!obligations.length) {
    console.log(JSON.stringify({ positions: [] }, null, 2));
    process.exit(0);
  }

  // refreshedStats.userTotalDeposit is the authoritative deposit value —
  // it properly converts cToken shares to underlying USD amounts.
  // Raw depositedAmount fields are cToken shares, NOT underlying token units.
  let totalUsdcDepositedUsd = 0;
  for (const obl of obligations) {
    const stats = obl?.refreshedStats;
    const userTotalDeposit = parseFloat(stats?.userTotalDeposit || "0");
    if (!isNaN(userTotalDeposit) && userTotalDeposit > 0) {
      totalUsdcDepositedUsd += userTotalDeposit;
      continue;
    }

    // Fallback: try documented deposits marketValue (already in USD)
    const documentedDeposits = asArray<any>(obl.deposits);
    for (const dep of documentedDeposits) {
      if (dep.mintAddress === USDC_MINT) {
        const marketValue = parseFloat(dep.marketValue || "0");
        if (!isNaN(marketValue) && marketValue > 0) {
          totalUsdcDepositedUsd += marketValue;
        }
      }
    }
  }

  const positions: { token: string; deposited_value: number; apy_percent: number }[] = [];
  if (totalUsdcDepositedUsd > 0) {
    positions.push({
      token: "USDC",
      deposited_value: parseFloat(totalUsdcDepositedUsd.toFixed(4)),
      apy_percent: apyPercent,
    });
  }

  console.log(JSON.stringify({ positions }, null, 2));
}

main().catch((err) => fail(`status failed: ${err.message || err}`));
