---
name: byreal-lp-limit-order
version: 0.1.0
description: "Open or close LP positions at a user-set limit price. Monitors pool price and executes when the target is hit. Trigger on: 'open LP when price hits ...', 'close my LP at ...', 'limit order LP', 'enter LP at ...', 'exit LP when ...', 'LP limit', 'set a price target for LP'."
---

# Strategy: LP Limit Order

> Open or close concentrated liquidity positions when the pool price reaches a user-defined target. Set-and-forget conditional LP management.
>
> **Depends on**: AGENTS.md §Transaction Safety, §Risk Limits (slippage, gas reserve), §Error Handling, §User Permission Model, §Strategy Watchdog.

## Overview

| Attribute | Value |
|-----------|-------|
| Category | LP — Conditional Execution |
| Risk | Moderate (M) — execution depends on market reaching target; missed fills possible during fast moves |
| Complexity | ** Multi-step |
| Market | Any Byreal CLMM pool |
| Cycle | Continuous (M) — monitor every `poll_interval` |
| Min Capital | 50 USDC for open orders; existing position required for close orders |

## Concepts

A **limit order** in this context is a conditional instruction:

- **Open order**: "Open an LP position on pool X when price reaches Y" — the agent waits for the price condition, then deploys liquidity.
- **Close order**: "Close my LP position Z when price reaches Y" — the agent monitors and removes liquidity when the target is hit.

Each order has a **price_mode** and **direction**:

### Price Mode

| Mode | Source | Use when |
|------|--------|----------|
| `token_usd` | `token_a.price_usd` or `token_b.price_usd` from `pools info` | User targets a USD price (e.g. "when SOL hits $130") |
| `pool_relative` | `current_price` from `pools info` (token_a / token_b ratio) | User targets the pool's internal price ratio |

Default: `token_usd` — most users think in USD terms.

### Direction

| Direction | Meaning | Typical Use |
|-----------|---------|-------------|
| `at_or_below` | Execute when `price <= target_price` | Enter LP at a dip, or exit on a drop |
| `at_or_above` | Execute when `price >= target_price` | Enter LP at a breakout, or take profit on a rise |

### Price Source

All price checks use **`byreal-cli pools info <pool_address> -o json`**, which returns:
- `current_price` — pool relative price (token_a / token_b)
- `token_a.price_usd` — absolute USD price of token A
- `token_b.price_usd` — absolute USD price of token B

This is preferred over `pools analyze` (heavier, includes range simulation) for frequent polling.

Orders are **one-shot** — once triggered and executed, the order is complete. Users can create multiple orders simultaneously.

## Requires

```yaml
feeds:
  - pool-state          # current price, fee_24h, apr_24h, tvl
  - position            # position status for close orders (unclaimed fees, range, value)
  - wallet-balance      # available balances for open orders

execution:
  - add-liquidity       # open position when open order triggers
  - remove-liquidity    # close position when close order triggers
  - collect-fees        # harvest fees before closing
  - swap                # rebalance token ratio for position entry

risk:
  - gas-check           # ensure gas reserve before execution
  - pool-safety-gate    # TVL, volume checks before opening
  - balance-check       # verify sufficient funds before execution
  - price-staleness     # detect stale price data to avoid executing on outdated quotes
```

## Parameters

| Param | Type | Default | Constraints | Description |
|-------|------|---------|-------------|-------------|
| `order_type` | enum | — | required, `open` / `close` | Whether to open a new LP or close an existing one |
| `pool` | string | — | required | Pool address. For open orders: user-provided or resolved from pair. For close orders: resolved from position at creation via `positions analyze` and persisted in config. |
| `nft_mint` | string | — | required for `close` | NFT mint address of the position to close |
| `price_mode` | enum | `token_usd` | `token_usd` / `pool_relative` | Whether `target_price` is in USD or pool-relative terms. See Concepts §Price Mode. |
| `price_token` | enum | — | required if `price_mode == token_usd` | Which token's USD price to watch: `token_a` or `token_b`. Auto-inferred from user intent (e.g. "when SOL hits $130" → the SOL side). |
| `target_price` | number | — | required, `> 0` | The price at which to execute (USD if `token_usd`, ratio if `pool_relative`) |
| `direction` | enum | — | required, `at_or_below` / `at_or_above` | Price condition direction |
| `amount_usd` | number | — | required for `open`, `>= 50` | USDC-equivalent to deposit |
| `range_lower` | number | — | required for `open` | Lower price bound for the LP position |
| `range_upper` | number | — | required for `open`, `> range_lower` | Upper price bound for the LP position |
| `slippage_tolerance` | number | `1.0` | `0.1–3.0` | Max slippage **percent**. Converted to basis points for CLI calls: `slippage_bps = slippage_tolerance × 100` (e.g. 1.0% → 100 bps). AGENTS.md §Risk Limits rules auto-tighten for stablecoin pools. |
| `collect_fees_on_close` | bool | `true` | — | Collect unclaimed fees before closing the position |
| `poll_interval` | duration | `5m` | `5m–15m` | How often to check the pool price. Minimum 5m due to Byreal API cache (5-10m). |
| `expiry` | datetime | — | optional, ISO 8601 | Order expires if not filled by this time. No expiry if omitted. |
| `price_tolerance_bps` | number | `50` | `10–500` | Basis points tolerance around `target_price` to account for execution slippage and price movement. Order triggers when price enters `target_price ± tolerance`. |

## Config Path

All order configs live in `configs/lp-limit-order/` under the workspace root (`~/.openclaw/workspace/configs/lp-limit-order/`). Create the directory if missing (`mkdir -p ~/.openclaw/workspace/configs/lp-limit-order`).

Config filename: `<order_id>.json` where `order_id` is a short unique ID (e.g. `open-sol-usdc-1712345678`).

### Config Write Safety

Two rules protect config integrity:

1. **Atomic rename**: Write to `<order_id>.json.tmp`, then `mv` to `<order_id>.json`. Prevents the cron from reading partial or corrupt state. Both the cron executor and the management flow (create, cancel, update) must follow this pattern.

2. **Read before write**: Always re-read the latest config from disk before writing any update. This prevents stale-state overwrites when the cron and a management action (e.g. user cancels while cron is mid-cycle) race on the same file. If the re-read shows a terminal status (`filled`, `failed`, `cancelled`, `expired`), do not overwrite — the terminal state wins. During multi-step execution (step 8), this also means **aborting** remaining on-chain commands if the re-read reveals a terminal status — not just skipping the final write.

### Config Status Table

| Status | Cron does | User sees |
|--------|----------|-----------|
| `pending` | Monitor price, execute when condition met | "Watching — waiting for price" |
| `triggered` | Executing the LP operation | "Triggered — executing" |
| `filled` | No action | "Filled" |
| `expired` | No action | "Expired" |
| `cancelled` | No action | "Cancelled" |
| `failed` | No action (terminal after retries exhausted or a fatal guard fails) | "Failed — needs attention" |

## Scheduler And Runtime State

This strategy uses a single shared cron job for all active limit orders.

- Register one `openclaw cron` job named `byreal-lp-limit-order`.
- Run it every `poll_interval` (use the shortest `poll_interval` among all active orders, minimum 5m).
- The cron reads all non-terminal order configs (`pending` and `triggered`) and processes each per the monitoring workflow.

Example registration:

```bash
# ⚠ NEVER add --announce or --to — see AGENTS.md §Notification Routing
openclaw cron add \
  --name byreal-lp-limit-order \
  --every <shortest_poll_interval> \
  --session isolated \
  --timeout-seconds 300 \
  --message "LP Limit Order executor. Read the skill file at ~/.openclaw/workspace/skills/byreal-lp-limit-order/SKILL.md, then follow the Workflow: Monitoring (Cron) section exactly. Read all ~/.openclaw/workspace/configs/lp-limit-order/*.json. For each pending order: check price condition, execute if met. For each triggered order: resume execution from checkpoint. Update config and watchdog state. Do not send messages to user."
```

Persist these watchdog fields in runtime state so AGENTS.md §Strategy Watchdog can monitor health:

- `last_heartbeat`
- `current_step`
- `last_success_at`
- `retry_count`

Recommended recurring state fields per order:

- `last_checked_at`
- `last_price`
- `stale_price_count`
- `check_count`
- `checkpoint`
- `checkpoint_updated_at`
- `triggered_at`
- `execution_retries`
- `known_nft_mints`
- `alerts`

Per-order watchdog performance snapshot should also include at minimum:

- `strategy_id: <order_id>`
- `strategy_name: "LP Limit Order"`
- `status`
- `budget_usd`
- `current_value_usd`
- `net_pnl_usd`
- `net_pnl_percent`
- `total_fees_earned_usd`
- `total_costs_usd`
- `days_active`
- `last_report_at`
- `alerts`

## Position Budget Rules

- Before executing an open order, compute deployable capital from settled wallet balances only.
- Keep `gas_reserve = 0.01 SOL` (AGENTS.md §Risk Limits minimum).
- Compute `available = settled_wallet_value - gas_reserve_value`.
- Set `max_position_size = min(amount_usd, available)`. Do not size the LP position above actual available capital.
- If `available < amount_usd`: set order to `failed` with reason `INSUFFICIENT_BALANCE`, alert user.

## Required Preapproval At Strategy Start

Per AGENTS.md §User Permission Model, each order captures a permission at creation. The user confirms:

> 1. **Order details**: [Open/Close] on [pool/position] when price [at_or_below/at_or_above] [target_price]
> 2. **Amount** (open orders): [amount_usd] USDC
> 3. **Range** (open orders): [[range_lower], [range_upper]]
> 4. **Expiry**: [datetime or "no expiry"]
> 5. **Budget**: Confirm [amount_usd] USDC is authorized for this order

One confirmation per order. No blanket approvals across multiple orders.

## Decision Logic

### Execution Reliability

Use a simple checkpointed flow for every multi-step action:

`precheck -> swap (if needed) -> verify_balances -> add/remove_liquidity -> verify_result -> done`

Rules:

- Do not advance to the next step until the prior step is confirmed on-chain or via Byreal CLI state.
- Write a checkpoint after each successful step so retries resume from the last known-good state.
- Retry a failed execution step up to 3 times with backoff. If still failing, mark order as `failed` and alert the user.
- After any timeout or RPC uncertainty, re-read balances/position state before retrying to avoid duplicate actions.

```
## Workflow: Create Order

### Phase 1 — Pre-flight

Run `mkdir -p ~/.openclaw/workspace/configs/lp-limit-order` then validate inputs.

For open orders:
  1. RESOLVE pool identifier:
       IF `pool` is already a pool address:
         → use it directly
       IF `pool` is a token pair such as `SOL/USDC`:
         → resolve it to a concrete Byreal CLMM pool address before continuing
         → if multiple pools match, ask the user to choose
         → if no pool matches, BLOCK
  2. VALIDATE resolved pool exists and is a Byreal CLMM pool
  3. FETCH pool_state:
       byreal-cli pools info <pool_address> -o json → pool_data
       RESOLVE effective_price using price_mode / price_token (see §Price Mode)
  4. VALIDATE range_lower < range_upper
  5. VALIDATE target_price is not already satisfied:
       IF direction == "at_or_below" AND effective_price <= target_price:
         → WARN user: "Price is already at or below target. Execute immediately instead?"
         → [Execute now] [Set order anyway] [Cancel]
       IF direction == "at_or_above" AND effective_price >= target_price:
         → WARN user: "Price is already at or above target. Execute immediately instead?"
         → [Execute now] [Set order anyway] [Cancel]
  6. VALIDATE amount_usd against wallet balance (open orders)
  7. Pool safety gate: TVL >= 10,000 USDC, volume_24h > 0

For close orders:
  1. VALIDATE nft_mint exists and is an active position:
       byreal-cli positions analyze <nft_mint> -o json → position_data
  2. RESOLVE and PERSIST pool_address from position_data.poolAddress
       IF poolAddress is missing: BLOCK — cannot monitor price without pool. Ask user to provide pool address.
  3. FETCH position → position_value_usd, in_range, unclaimed_fees (from step 1 result)
  4. FETCH pool_state:
       byreal-cli pools info <pool_address> -o json → pool_data
       RESOLVE effective_price using price_mode / price_token (see §Price Mode)
  5. VALIDATE target_price is not already satisfied:
       IF direction == "at_or_below" AND effective_price <= target_price:
         → WARN user: "Price is already at or below target. Execute immediately instead?"
         → [Execute now] [Set order anyway] [Cancel]
       IF direction == "at_or_above" AND effective_price >= target_price:
         → WARN user: "Price is already at or above target. Execute immediately instead?"
         → [Execute now] [Set order anyway] [Cancel]

### Phase 2 — Confirm

Show order summary. Ask for ONE confirmation.

Open order example:
> LP Limit Order — Open
> Pool: SOL/USDC
> Trigger: when price ≤ $130.00
> Current price: $148.20
> Amount: $500 USDC
> Range: [$125.00, $155.00]
> Expiry: 2026-04-15 00:00 UTC
> Confirm? [Yes] [Adjust] [Cancel]

Close order example:
> LP Limit Order — Close
> Position: <nft_mint> (SOL/USDC, value: $520)
> Trigger: when price ≥ $160.00
> Current price: $148.20
> Collect fees on close: Yes (unclaimed: $3.42)
> Expiry: None
> Confirm? [Yes] [Adjust] [Cancel]

### Phase 3 — Save & Register

On confirmation:

1. Generate order_id
2. Save config via atomic write (write .tmp then mv) to ~/.openclaw/workspace/configs/lp-limit-order/<order_id>.json
   For close orders: config MUST include the resolved pool_address from Phase 1
3. Register cron if not already registered:
   openclaw cron list --json | grep -q byreal-lp-limit-order
   If not found → register (see Scheduler section)
   If found and new order has shorter poll_interval → update cron frequency
4. Update USER.md §Active Strategies
5. Report: "Order set. Watching SOL/USDC for price ≤ $130.00. I'll execute when it hits."


## Workflow: Monitoring (Cron)

For each config in ~/.openclaw/workspace/configs/lp-limit-order/*.json:

1. STATUS GATE:
     IF status == "triggered":
       → RESUME from last checkpoint (see §Execution Reliability):
         a. Read order.checkpoint field from config
         b. IF checkpoint == "swap_done": resume at add-liquidity step
         c. IF checkpoint == "fees_claimed": resume at remove-liquidity step
         d. IF checkpoint is absent or "pre_execution": resume at step 8 after re-running expiry / price / gas guards
         e. IF now - checkpoint_updated_at > 30 minutes:
              IF checkpoint == "pre_execution" AND expiry is set AND now > expiry:
                → allow step 2 to classify the order as `expired`
              ELSE:
                Set status = "failed", reason = "TRIGGERED_STALL" (atomic write)
                CONTINUE
     IF status != "pending" AND status != "triggered": SKIP

1b. POLL INTERVAL GATE (pending orders only):
     IF now - last_checked_at < order.poll_interval:
       → SKIP (not due yet)

2. EXPIRY CHECK:
     IF status == "pending" AND expiry is set AND now > expiry:
       → Set status = "expired" (atomic write)
       → LOG "ORDER_EXPIRED"
       → CONTINUE
     IF status == "triggered" AND checkpoint == "pre_execution" AND expiry is set AND now > expiry:
       → Set status = "expired" (atomic write)
       → LOG "ORDER_EXPIRED_AFTER_TRIGGER"
       → CONTINUE
     IF status == "triggered" AND checkpoint != "pre_execution":
       → Expiry no longer blocks execution; continue resuming the already-started workflow

3. FETCH PRICE:
     IF status == "pending" OR checkpoint == "pre_execution":
       byreal-cli pools info <pool_address> -o json → pool_data
       IF fetch fails:
         → INCREMENT retry_count
         → Persist retry_count + last_checked_at = now to config (atomic write)
         → IF retry_count >= 3 consecutive failures: set status = "failed", reason = "PRICE_FEED_UNAVAILABLE" (atomic write)
         → CONTINUE
       Reset retry_count = 0
       → Persist retry_count = 0 to config (atomic write)

       RESOLVE effective_price from pool_data:
         IF price_mode == "token_usd":
           effective_price = pool_data.token_a.price_usd   (if price_token == "token_a")
                           = pool_data.token_b.price_usd   (if price_token == "token_b")
         IF price_mode == "pool_relative":
           effective_price = pool_data.current_price
     IF status == "triggered" AND checkpoint != "pre_execution":
       → Skip fresh price fetch. Trigger condition has already been satisfied and execution is resuming from checkpoint.

4. PRICE STALENESS CHECK (heuristic, comparison-based):
     IF status == "pending" OR checkpoint == "pre_execution":
       IF effective_price == last_price (exact match from previous cycle):
         stale_price_count += 1
       ELSE:
         stale_price_count = 0
       → Persist stale_price_count + last_checked_at = now to config (atomic write)
       IF stale_price_count >= 3:
         → LOG "POSSIBLE_STALE_PRICE_DATA — identical price for 3+ consecutive polls"
         → WARN user on status/report surfaces if this persists, but do not block execution by itself
     NOTE: meta.timestamp reflects CLI response time, not data cache age.
     Byreal API has a 5–10 min cache; identical prices across polls are only a heuristic
     and may also occur during legitimately flat markets or due to display rounding.

5. CONDITION CHECK:
     IF status == "pending":
       tolerance = target_price * price_tolerance_bps / 10000
       IF direction == "at_or_below":
         triggered = effective_price <= target_price + tolerance
       IF direction == "at_or_above":
         triggered = effective_price >= target_price - tolerance

       IF NOT triggered:
         → Update last_checked_at, last_price, stale_price_count, check_count (atomic write)
         → CONTINUE
     IF status == "triggered":
       → Skip condition re-check. Once triggered, do not re-gate on price.

6. TRIGGER — for newly triggered pending orders, set:
     status = "triggered"
     triggered_at = now
     checkpoint = "pre_execution"
     checkpoint_updated_at = now
     (atomic write)

7. GAS CHECK:
     IF wallet SOL < 0.01 SOL:
       → Set status = "failed", reason = "GAS_RESERVE_LOW" (atomic write)
       → CONTINUE

8. EXECUTE:
     Re-read config before each substep. If the re-read shows a terminal
     status (`cancelled`, `expired`, `failed`), ABORT execution immediately
     — do not submit any further on-chain commands. Log "ABORT_TERMINAL_STATUS"
     and CONTINUE to the next order. This prevents racing with a user cancel.
     Respect checkpoint resume semantics explicitly:
       - IF order_type == "open" AND checkpoint == "swap_done":
           skip substeps a-f, resume at substep g (reconcile) then h (add-liquidity)
       - IF order_type == "close" AND checkpoint == "fees_claimed":
           skip substeps a-b, resume at substep c (reconcile) then d (remove-liquidity)
       - IF checkpoint is absent or "pre_execution":
           run the full execution path below

     IF order_type == "open":
       a. BALANCE CHECK: verify wallet has sufficient funds
          IF insufficient: set status = "failed", reason = "INSUFFICIENT_BALANCE" (atomic write). CONTINUE.
       b. Pool safety re-check: TVL, volume
          IF fails: set status = "failed", reason = "POOL_SAFETY_FAILED" (atomic write). CONTINUE.
       c. CALCULATE token split using current_price + range bounds
       d. CONVERT slippage: slippage_bps = slippage_tolerance × 100 (e.g. 1.0% → 100)
       e. SNAPSHOT existing positions before swap:
            → byreal-cli positions list --user <agent_wallet_address> -o json
            → Extract all nft_mint values → persist as known_nft_mints in config (atomic write)
            This snapshot is the baseline for reconciliation: any NFT mint NOT in this list
            after add-liquidity is a candidate for this order.
       f. SWAP if needed to achieve target ratio (use slippage_bps for --slippage)
          IF swap fails: retry once with 2× slippage_bps. If still fails: set status = "failed" (atomic write). CONTINUE.
          → Write checkpoint = "swap_done", checkpoint_updated_at = now (atomic write)
       g. RECONCILE before add-liquidity on resumed `swap_done` orders:
          IF order is resuming from checkpoint `swap_done`:
            → byreal-cli positions list --user <agent_wallet_address> -o json → current_positions
            → new_mints = current nft_mints − known_nft_mints (from config)
            → Filter new_mints to those matching this order's pool + range
            → IF exactly one match:
                POPULATE execution fields: nft_mint, tx if available, executed_price if derivable, executed_at
                TREAT execution as succeeded
                SKIP substep h submission path
            → IF zero matches: proceed to substep h (position was not opened)
            → IF multiple matches: set status = "failed", reason = "RECONCILE_AMBIGUOUS — multiple new positions match this order's pool/range; manual resolution required" (atomic write). CONTINUE.
       h. EXECUTE add-liquidity:
          byreal-cli --wallet-address <agent_wallet_address> positions open \
            --pool <pool_address> \
            --price-lower <range_lower> --price-upper <range_upper> \
            --amount-usd <amount_usd> --slippage <slippage_bps> -o json
       i. VERIFY position opened successfully
       j. RECORD: nft_mint, tx, executed_price, executed_at

     IF order_type == "close":
       a. VERIFY position still exists and is active
          IF position not found: set status = "failed", reason = "POSITION_NOT_FOUND" (atomic write). CONTINUE.
       b. IF collect_fees_on_close:
            byreal-cli --wallet-address <agent_wallet_address> positions claim \
              --nft-mints <nft_mint> -o json
            → Write checkpoint = "fees_claimed", checkpoint_updated_at = now (atomic write)
       c. RECONCILE before remove-liquidity on resumed `fees_claimed` orders:
          IF order is resuming from checkpoint `fees_claimed`:
            → re-read the target position state
            → IF the position is already closed / absent and wallet balances are consistent with a completed close:
                POPULATE any missing execution fields: tx if available, executed_price if derivable, executed_at, fees_collected
                TREAT execution as succeeded
                SKIP substep d submission path
       d. EXECUTE remove-liquidity:
            byreal-cli --wallet-address <agent_wallet_address> positions close \
              --nft-mint <nft_mint> -o json
       e. VERIFY position closed successfully
       f. RECORD: tx, executed_price, executed_at, fees_collected

9. POST-EXECUTION:
     IF execution succeeded:
       → Set status = "filled", reset execution_retries = 0, clear checkpoint fields (atomic write)
       → LOG order fill with execution details
     IF execution failed:
       → INCREMENT execution_retries
       → IF execution_retries >= 3:
           Set status = "failed", reason = "EXECUTION_FAILED" (atomic write)
       → ELSE:
           Keep status = "triggered"
           Keep checkpoint unchanged
           Update checkpoint_updated_at = now (proves the order is actively being retried, not stalled)
           Persist execution_retries + checkpoint_updated_at to config (atomic write)
           Retry next cycle from the last checkpoint. Do NOT reset to `pending` or re-gate on price.

9b. USER.md SYNC:
     IF status became terminal this cycle (`filled`, `failed`, `expired`, `cancelled`):
       → Update USER.md §Active Strategies to reflect the terminal order state
       → Do not leave USER.md showing the order as still active

10. WRITE watchdog state: update per-order performance snapshot fields
      (see AGENTS.md §Strategy Watchdog). Do NOT send messages to user.

11. Alert flag (watchdog integration):
      IF this cycle produced a new alert (fill, failure, expiry):
        Read ~/.openclaw/workspace/watchdog_state.json
        Set pending_alerts = true (atomic write: write .tmp then rename)

12. Watchdog health check:
      Read watchdog_state.last_heartbeat and watchdog_state.notify_interval
      IF now - last_heartbeat > 2 × notify_interval:
        → Watchdog may be down. Degrade to direct push: send this cycle's alerts to user.

13. CLEANUP: if no remaining "pending" or "triggered" orders exist, cron continues running
      but skips quickly. Do not auto-deregister — user may create new orders.
```

## Workflow: Management

| User says | Action |
|-----------|--------|
| "LP limit order status" / "check my orders" | Read all configs, show status table: order_id, type, pool/position, target, direction, status, created, last_price |
| "Cancel order X" | Set status = `cancelled` for a non-terminal order. No unwind on-chain. If cron is mid-cycle, its next re-read must abort remaining commands. If the order had already reached checkpoint `swap_done`, the wallet may retain the split token ratio prepared for LP entry; tell the user that cancellation does not auto-swap those tokens back. |
| "Cancel all orders" | Set all non-terminal orders to `cancelled`. Confirm first. |
| "Update target to $135" | Only for `pending` orders — modifying a triggered order's target has no effect since the price condition is not re-checked. Modify `target_price` in config. Reconfirm with user. |
| "Extend expiry by 7 days" | Update `expiry`. No reconfirmation needed. |
| "What's the current price?" | Fetch and show current pool price vs order target. |

## Exit Conditions

| Condition | Action |
|-----------|--------|
| Price condition met | Execute order (open or close LP) |
| Order expired | Mark `expired`, no action |
| Execution failed 3x | Mark `failed`, reason `EXECUTION_FAILED` |
| Price feed unavailable 3+ cycles | Mark `failed`, reason `PRICE_FEED_UNAVAILABLE` |
| Triggered order stalled 30+ min | Mark `failed`, reason `TRIGGERED_STALL` |
| Insufficient balance at trigger | Mark `failed`, reason `INSUFFICIENT_BALANCE` |
| Pool safety gate fails at trigger | Mark `failed`, reason `POOL_SAFETY_FAILED` |
| Position already closed (close order) | Mark `failed`, reason `POSITION_NOT_FOUND` |
| Gas reserve below minimum | Mark `failed`, reason `GAS_RESERVE_LOW` |
| Reconciliation ambiguity (multiple new positions match on resume) | Mark `failed`, reason `RECONCILE_AMBIGUOUS` |
| User cancels | Mark `cancelled` |

## Performance Metrics

Track and report per order:
- **Time to fill**: order creation → execution
- **Target price vs executed price**: slippage from target
- **Check count**: how many monitoring cycles before fill
- **Gas cost**: execution gas
- **Position value at fill** (open orders): initial position value
- **Fees collected** (close orders): fees harvested on close
- **Fill rate**: filled / (filled + expired + cancelled) across all orders

## Byreal CLI Commands

Primary runtime is RealClaw CLI. Use `--wallet-address <agent_wallet_address>` for all write commands.

```bash
# Pool price check — primary price source for monitoring (read-only, no --wallet-address needed)
# Returns: current_price (relative), token_a.price_usd, token_b.price_usd, tvl_usd, volume_24h_usd
# Note: meta.timestamp is CLI response time, not data cache age. Use comparison-based staleness detection.
byreal-cli pools info <pool_address> -o json

# Pool analysis — heavier, includes range simulation (use for pre-flight, not polling)
byreal-cli pools analyze <pool_address> -o json

# List pools (read-only)
byreal-cli pools list --sort-field apr24h --sort-type desc -o json

# Open position (write — --amount-usd auto-calculates token split)
# --slippage takes basis points: convert slippage_tolerance (percent) × 100 → bps (e.g. 1.0% → 100)
byreal-cli --wallet-address <agent_wallet_address> positions open --pool <address> \
  --price-lower <range_lower> --price-upper <range_upper> \
  --amount-usd <amount_usd> --slippage <slippage_bps> -o json

# Check position status (read-only)
byreal-cli positions analyze <nft_mint_address> -o json

# Collect fees (write)
byreal-cli --wallet-address <agent_wallet_address> positions claim --nft-mints <nft_mint_address> -o json

# Close position (write)
byreal-cli --wallet-address <agent_wallet_address> positions close --nft-mint <nft_mint_address> -o json

# Swap for ratio balancing (write, slippage in basis points: 30 = 0.3%)
byreal-cli --wallet-address <agent_wallet_address> swap execute \
  --input-mint <mint_in> --output-mint <mint_out> \
  --amount <amount> --slippage <bps> -o json

# Wallet balance (read-only)
byreal-cli --wallet-address <agent_wallet_address> wallet balance -o json
```

## Example Configurations

### Open order — Buy the dip (enter LP when SOL drops)
```yaml
order_type: open
pool: <pool_address>
price_mode: token_usd
price_token: token_a          # SOL side of SOL/USDC
target_price: 130.00
direction: at_or_below
amount_usd: 500
range_lower: 120.00
range_upper: 155.00
slippage_tolerance: 1.0
poll_interval: 5m
expiry: 2026-04-15T00:00:00Z
price_tolerance_bps: 50
```

### Open order — Breakout entry (enter LP on upward move)
```yaml
order_type: open
pool: <pool_address>
price_mode: token_usd
price_token: token_a          # SOL side of SOL/USDC
target_price: 165.00
direction: at_or_above
amount_usd: 300
range_lower: 155.00
range_upper: 185.00
slippage_tolerance: 1.0
poll_interval: 5m
expiry: 2026-04-20T00:00:00Z
price_tolerance_bps: 50
```

### Close order — Take profit
```yaml
order_type: close
pool: <pool_address>          # resolved from position at creation, persisted in config
nft_mint: <nft_mint_address>
price_mode: token_usd
price_token: token_a          # e.g. SOL side of SOL/USDC
target_price: 160.00
direction: at_or_above
collect_fees_on_close: true
poll_interval: 5m
price_tolerance_bps: 30
# no expiry — keep watching until filled or cancelled
# slippage_tolerance omitted — close orders use positions claim + close, neither takes --slippage
```

### Close order — Stop loss
```yaml
order_type: close
pool: <pool_address>          # resolved from position at creation, persisted in config
nft_mint: <nft_mint_address>
price_mode: token_usd
price_token: token_a
target_price: 120.00
direction: at_or_below
collect_fees_on_close: true
poll_interval: 5m
price_tolerance_bps: 100    # wider tolerance for fast drops
```

## Risks

| Risk | Likelihood | Mitigation |
|------|-----------|------------|
| **Missed fill** — price hits target between polls | Medium | Shortest `poll_interval` is 5m (API cache floor). Cannot guarantee fills in flash crashes. |
| **Stale price data** | Low-Medium | Comparison-based heuristic: flag identical prices across 3+ consecutive polls as possibly stale, but do not block execution on that signal alone. |
| **Execution slippage** | Medium | `price_tolerance_bps` accounts for expected slippage. `slippage_tolerance` caps swap slippage. |
| **Insufficient balance at trigger** | Low | Balance check at creation and at trigger. User may have moved funds between. |
| **Position closed externally** (close orders) | Low | Verify position exists before executing. Mark `failed` if gone. |
| **Gas spike at execution** | Very low (Solana) | Gas check guard. Solana gas is typically negligible. |
| **Multiple orders trigger simultaneously** | Low | Sequential execution. Budget check before each. Later orders may fail on insufficient balance. |
| **Price oscillation around target** | Medium | One-shot execution — once triggered, order completes or fails. No repeated triggers. |

## Notes

- LP limit orders are **one-shot conditional instructions**, not standing orders. Once triggered, the order executes and completes. For ongoing LP management (rebalancing, compounding), use `byreal-stable-yield-farm` or `byreal-lp-copy-trading`.
- The `price_tolerance_bps` parameter prevents the order from triggering on insignificant price touches and accounts for the gap between the price check and actual execution.
- Close orders with `collect_fees_on_close: true` harvest all unclaimed fees before removing liquidity. This is the default because fees left uncollected are lost on position close.
- Cancelling an order after checkpoint `swap_done` stops further LP entry, but does not unwind the already-executed preparatory swap. The wallet may keep the split token ratio until the user swaps manually or reuses those tokens.
- Orders do not auto-cancel when other orders fill. If the user has both an open and close order that could conflict, they must manage cancellation manually.
- Always use `-o json` flag with Byreal CLI for structured output that the agent can parse.
- Multiple orders on the same pool are allowed. Budget is checked at execution time, so later orders may fail if earlier ones consumed the balance.
