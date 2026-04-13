/**
 * Copy LP — Rank copy candidates by effective liquidity
 *
 * Usage:
 *   bun rank-candidates.ts --pool <pool_address> [--page-size 20]
 *
 * Output (stdout JSON):
 *   { pool: {...}, candidates: [{...}], filtered_out: number }
 *
 * Delegates data fetching to byreal-cli (handles CLMM price math, decimals,
 * inRange detection). This script only does the ranking calculation.
 */

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

function parseArgs(): { pool: string; pageSize: number } {
  const argv = process.argv.slice(2);
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--") && i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      args.set(argv[i].slice(2), argv[++i]);
    }
  }
  const pool = args.get("pool");
  if (!pool) fail("Usage: bun rank-candidates.ts --pool <pool_address>");
  return { pool, pageSize: parseInt(args.get("page-size") || "20") };
}

interface PoolInfo {
  address: string;
  pair: string;
  tvl: number;
  fee24h: number;
  fee7d: number;
  feeDaily: number;
  currentPrice: number;
}

interface RankedCandidate {
  positionAddress: string;
  nftMintAddress: string;
  walletAddress: string;
  pair: string;
  poolAddress: string;
  tickLower: number;
  tickUpper: number;
  priceLower: number;
  priceUpper: number;
  liquidityUsd: number;
  effectiveLiquidity: number;
  effectiveShare: number;
  estFeeDailyUsd: number;
  earnedUsd: number;
  earnedUsdPercent: number;
  bonusUsd: number;
  copies: number;
  positionAgeDays: number;
  rangeHealthPct: number;
  nearBoundary: boolean;
}

function cli(args: string[]): any {
  const result = Bun.spawnSync(["byreal-cli", ...args, "-o", "json"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    fail(`byreal-cli ${args.join(" ")} failed: ${result.stderr.toString()}`);
  }
  return JSON.parse(result.stdout.toString());
}

function fetchPool(poolAddress: string): PoolInfo {
  // Search across multiple pages since pool may not be in the first page
  let p: any = null;
  for (let page = 1; page <= 5 && !p; page++) {
    const data = cli(["pools", "list", "--page-size", "50", "--sort-field", "tvl", "--page", String(page)]);
    const pools = data?.data?.pools || [];
    if (!pools.length) break;
    p = pools.find((pool: any) => pool.id === poolAddress);
  }
  if (!p) fail(`Pool not found in top 250 pools: ${poolAddress}`);

  const fee24h = parseFloat(p.fee_24h_usd || "0");
  const fee7d = parseFloat(p.fee_7d_usd || "0");

  return {
    address: poolAddress,
    pair: p.pair || "?/?",
    tvl: parseFloat(p.tvl_usd || "0"),
    fee24h,
    fee7d,
    feeDaily: fee7d > 0 ? fee7d / 7 : fee24h,
    currentPrice: parseFloat(p.current_price || "0"),
  };
}

function fetchPositions(poolAddress: string, pageSize: number): any[] {
  const data = cli([
    "positions", "top-positions",
    "--pool", poolAddress,
    "--sort-field", "liquidity",
    "--status", "0",
    "--page-size", String(pageSize),
  ]);
  return data?.data?.positions || [];
}

const MIN_TICK_WIDTH = 100;

function capitalEfficiency(priceLower: number, priceUpper: number): number {
  if (priceLower <= 0 || priceUpper <= priceLower) return 0;
  return 1 / (Math.sqrt(priceUpper) - Math.sqrt(priceLower));
}

function rangeHealth(currentPrice: number, priceLower: number, priceUpper: number): { pct: number; factor: number; nearBoundary: boolean } {
  if (priceLower >= priceUpper || currentPrice <= priceLower || currentPrice >= priceUpper) {
    return { pct: 0, factor: 0, nearBoundary: true };
  }
  const pct = (currentPrice - priceLower) / (priceUpper - priceLower) * 100;
  const nearBoundary = pct < 10 || pct > 90;
  // Scoring: 0 at edges, ramps to 1.0 between 10%-90%, flat 1.0 in the middle
  const distFromEdge = Math.min(pct, 100 - pct); // 0-50
  const factor = Math.min(distFromEdge / 10, 1.0); // 0→1 over first 10%
  return { pct, factor, nearBoundary };
}

function main() {
  const { pool, pageSize } = parseArgs();

  const poolInfo = fetchPool(pool);
  const rawPositions = fetchPositions(pool, pageSize);

  // Use CLI-computed inRange, priceLower, priceUpper directly
  const positions = rawPositions.map((r: any) => ({
    positionAddress: r.positionAddress || "",
    nftMintAddress: r.nftMintAddress || "",
    walletAddress: r.walletAddress || "",
    poolAddress: r.poolAddress || pool,
    tickLower: r.tickLower ?? 0,
    tickUpper: r.tickUpper ?? 0,
    priceLower: parseFloat(r.priceLower || "0"),
    priceUpper: parseFloat(r.priceUpper || "0"),
    liquidityUsd: parseFloat(r.liquidityUsd || "0"),
    earnedUsd: parseFloat(r.earnedUsd || "0"),
    earnedUsdPercent: parseFloat(r.earnedUsdPercent || "0"),
    bonusUsd: parseFloat(r.bonusUsd || "0"),
    copies: r.copies || 0,
    positionAgeMs: r.positionAgeMs || 0,
    inRange: r.inRange === true,
    status: r.status ?? 0,
  }));

  const viable = positions.filter((p: any) =>
    p.inRange && p.status === 0 && (p.tickUpper - p.tickLower) >= MIN_TICK_WIDTH
  );
  const filteredOut = positions.length - viable.length;

  const withScores = viable.map((p: any) => {
    const capEff = capitalEfficiency(p.priceLower, p.priceUpper);
    const effLiq = p.liquidityUsd * capEff;
    const health = rangeHealth(poolInfo.currentPrice, p.priceLower, p.priceUpper);
    const score = effLiq * health.factor;
    return { ...p, effLiq, health, score };
  });

  const totalScore = withScores.reduce((s: number, p: any) => s + p.score, 0);

  const candidates: RankedCandidate[] = withScores
    .map((p: any) => {
      const scoreShare = totalScore > 0 ? p.score / totalScore : 0;
      const estFee = scoreShare * poolInfo.feeDaily;

      return {
        positionAddress: p.positionAddress,
        nftMintAddress: p.nftMintAddress,
        walletAddress: p.walletAddress,
        pair: poolInfo.pair,
        poolAddress: p.poolAddress,
        tickLower: p.tickLower,
        tickUpper: p.tickUpper,
        priceLower: p.priceLower,
        priceUpper: p.priceUpper,
        liquidityUsd: p.liquidityUsd,
        effectiveLiquidity: Math.round(p.effLiq),
        effectiveShare: parseFloat(scoreShare.toFixed(6)),
        estFeeDailyUsd: parseFloat(estFee.toFixed(4)),
        earnedUsd: p.earnedUsd,
        earnedUsdPercent: p.earnedUsdPercent,
        bonusUsd: p.bonusUsd,
        copies: p.copies,
        positionAgeDays: parseFloat((p.positionAgeMs / 86400000).toFixed(1)),
        rangeHealthPct: parseFloat(p.health.pct.toFixed(1)),
        nearBoundary: p.health.nearBoundary,
      };
    })
    .sort((a, b) => b.estFeeDailyUsd - a.estFeeDailyUsd);

  console.log(JSON.stringify({ pool: poolInfo, candidates, filtered_out: filteredOut }, null, 2));
}

main();
