---
name: byreal-kamino-credit
version: 0.1.0
description: "Manage a Kamino credit account with two explicit sections: manual credit actions (deposit collateral, withdraw collateral, borrow, repay, status) and a simple leveraged position strategy. Use when the user asks to borrow against Kamino collateral, repay Kamino debt, check Kamino health/LTV, or run a simple one-layer leveraged lending position."
---

# Skill: Kamino Credit

> Manage a Kamino credit account on Kamino Lend.
> This skill contains two hard-separated sections:
> 1. **Manual Credit** for direct user-driven lending account actions
> 2. **Leveraged Position** for a monitored one-layer leveraged strategy
>
> **Depends on**: AGENTS.md §User Permission Model, §Risk Limits, §Error Handling, §Strategy Watchdog, byreal-jupiter-swap for leverage entry/reduction swap legs.

## Overview

| Section | Purpose | Automation | Risk |
|--------|---------|------------|------|
| `manual_credit` | Deposit collateral, withdraw, borrow, repay, status | Minimal | Medium |
| `leveraged_position` | Maintain a simple one-layer leveraged lending position | Bounded, strategy-approved only | High |

These sections share Kamino account data and scripts, but they are **not** interchangeable:

- Manual borrow/repay does **not** create a strategy.
- Leveraged position does create strategy state, watchdog state, alerts, and unwind logic.
- The agent must always know which section is active before acting.
- Manual credit persists account state for continuity, but it must not register a cron or add a strategy row to USER.md unless the user explicitly starts the leveraged section.
- If a leveraged position is active, any manual credit action that changes collateral, debt, or approved risk parameters is a strategy modification and requires fresh confirmation before execution.

## Supported Scope (v1)

### Manual Credit

- Collateral asset: `USDC`
- Borrow assets: `SOL`, `USDT`, `cbBTC`
- Actions:
  - deposit collateral
  - withdraw collateral
  - borrow
  - repay
  - status

### Leveraged Position

- Base collateral: `USDC`
- Borrow assets: `SOL`, `USDT`, `cbBTC`
- Position style: one-layer only
- Actions:
  - enter
  - reduce
  - unwind
  - status

### Explicitly Out of Scope (v1)

- Recursive leverage loops
- Multiple simultaneous leveraged Kamino positions
- Multiple simultaneous supported borrow assets within one Kamino credit account
- Mixed-asset obligations that combine the supported `USDC`-collateral account with unsupported collateral or debt assets
- Auto-increasing leverage
- Cross-protocol routing
- Auto-refinance / rate switching
- New protocol support beyond Kamino Lend

## Shared Parameters

| Param | Type | Default | Constraints | Description |
|-------|------|---------|-------------|-------------|
| `protocol` | enum | `kamino` | `kamino` | Lending protocol |
| `collateral_token` | enum | `USDC` | `USDC` | Allowed collateral token in v1 |
| `borrow_token` | enum | `SOL` | `SOL`, `USDT`, `cbBTC` | Allowed borrow token whitelist in v1 |
| `gas_reserve_sol` | number | `0.02` | `>= 0.01` | Keep this much SOL in wallet |
| `max_post_borrow_ltv` | number | `0.30` | `0.05–0.50` | Hard refuse if projected LTV exceeds this |
| `min_health_factor` | number | `1.50` | `1.10–3.00` | Hard refuse if projected health factor drops below this |
| `stale_price_max_minutes` | number | `10` | `1–30` | Refuse decisions on stale price data |

## Shared Runtime State

Config path: `~/.openclaw/workspace/configs/kamino-credit/state.json`

V1 supports exactly one Kamino credit account state and at most one active `leveraged_position` per wallet / market.
Do not create multiple `kamino-credit` config files in v1.

Create the directory if missing (`mkdir -p ~/.openclaw/workspace/configs/kamino-credit`).

**Field semantics**:

- `collateral_value_usd`: current USD value of deposited collateral.
- `debt_value_usd`: current USD value of outstanding borrow.
- `current_value_usd`: **net account value** = `collateral_value_usd − debt_value_usd` (Kamino `netAccountValue`). Same definition for both sections.
- `budget_usd`: initial USDC committed by the user. For `manual_credit` this is the cumulative net deposit; for `leveraged_position` this is the base collateral the user approved at strategy start.
- `net_pnl_usd`: `current_value_usd − budget_usd − cumulative_costs`.
- `net_pnl_percent`: `net_pnl_usd / budget_usd × 100`.
- `total_costs_usd`: cumulative gas + swap fees + any interest paid net of interest earned.

Persist a standard account snapshot:

```json
{
  "section": "manual_credit",
  "status": "active",
  "collateral_token": "USDC",
  "collateral_value_usd": 1000,
  "borrow_token": "SOL",
  "debt_value_usd": 250,
  "supply_apy": 4.2,
  "borrow_apr": 7.8,
  "ltv": 0.25,
  "liquidation_ltv": 0.8,
  "health_factor": 3.2,
  "budget_usd": 1000,
  "current_value_usd": 750,
  "net_pnl_usd": 0,
  "net_pnl_percent": 0,
  "total_costs_usd": 0.01,
  "last_heartbeat": "2026-04-10T00:00:00Z",
  "last_report_at": "2026-04-10T00:00:00Z",
  "alerts": []
}
```

When `section = "leveraged_position"`, also persist the watchdog-visible strategy fields required by AGENTS.md:

```json
{
  "strategy_id": "kamino-credit-leverage",
  "strategy_name": "Kamino Credit — Leveraged Position",
  "status": "active",
  "budget_usd": 1000,
  "current_value_usd": 1012,
  "net_pnl_usd": 12,
  "net_pnl_percent": 1.2,
  "last_heartbeat": "2026-04-10T00:00:00Z",
  "last_report_at": "2026-04-10T00:00:00Z",
  "alerts": []
}
```

**Status values** (scoped by section):

For `section = "manual_credit"`:
- `inactive` — no obligation has ever been established
- `active` — the account has live collateral and/or debt
- `empty` — previously active, currently cleared (no collateral, no debt)
- `closed` — account explicitly closed by user

For `section = "leveraged_position"`:
- `active` — strategy running, cron monitoring
- `paused_needs_review` — stopped by a safety guard or ambiguous state, requires manual resolution
- `closed` — fully unwound, cron deregistered, USER.md entry removed

Manual credit must never set `paused_needs_review` — that status is reserved for the leveraged strategy.

**Config Write Safety**:

1. **Atomic rename**: Write to `state.json.tmp`, then `mv` to `state.json`. Prevents readers from seeing partial writes.

2. **Read before write**: Always re-read `state.json` before writing any update. This prevents the leveraged-position cron and manual-credit actions from clobbering each other. If the re-read shows a section / status the current flow did not expect, stop and reconcile before writing — never blindly overwrite.

3. **Cross-section lock**: While `section = "leveraged_position"` and `status = "active"`, manual credit actions that change collateral, debt, or approved risk parameters must be treated as strategy modifications. The manual flow must re-read state immediately before building any transaction, and if the cron has updated state since the user confirmed, the manual flow must re-confirm with the user instead of proceeding.

4. **Initial state (first run)**: If `state.json` does not exist when a workflow tries to re-read it, treat this as a clean first-run state equivalent to:
   ```json
   { "section": "manual_credit", "status": "inactive", "alerts": [] }
   ```
   Only the Manual Credit Status workflow and the Enter workflow are allowed to create `state.json` on first run. Other workflows (deposit, withdraw, borrow, repay, reduce, unwind, close, resume) must refuse on missing state.json and instruct the user to run `status` first. This avoids having every workflow handle initialization.

**Alert format**:

```json
{"type":"high_ltv","message":"LTV exceeded warn threshold","ltv":0.42}
```

When an alert is added or changed, also update `watchdog_state.json` → set `pending_alerts: true` (atomic write).

**State ownership rules**:

- `section = "manual_credit"`: account state only, no cron registration, no automatic strategy actions
- `section = "leveraged_position"`: full strategy state, cron-driven monitoring, watchdog-visible reporting, USER.md §Active Strategies entry

## Shared Data Model

Use Kamino obligation and reserve data to derive:

- current collateral value
- current debt value
- `supplyApy`
- `borrowApy`
- `loanToValue`
- `liquidationLtv`
- `borrowUtilization`
- `netAccountValue`

V1 account matching rule:

- Match only obligations with supported exposure: `USDC` deposit and/or whitelisted borrow (`SOL`, `USDT`, `cbBTC`)
- If zero matching obligations exist, treat the supported credit account as absent
- If more than one matching obligation exists, stop and require manual review; do not infer or merge them
- If a matched obligation also contains unsupported nonzero collateral or debt assets, stop and require manual review
- If a matched obligation contains more than one supported borrow asset, stop and require manual review

Use only current API data.

**Staleness enforcement** (applies to every workflow that reads obligation / reserve metrics):

- Let `data_age_minutes = (now − metrics_fetched_at)` in minutes.
- `obligation_stale = true` when ANY of the following hold:
  - `data_age_minutes > stale_price_max_minutes`
  - `obligation_price_status` indicates any reserve is marked stale by Kamino
  - `obligation_last_update_slot` is more than 150 slots behind current slot (~60s)
- If `obligation_stale = true`:
  - Manual workflows: REFUSE the current action, report staleness to user, do not retry automatically.
  - Leveraged monitor: add alert, write state atomically, set `watchdog_state.json.pending_alerts = true`, STOP this cycle.
- Never infer values when data is missing or stale.

**Missing obligation recovery**:

All atomic writes in this section must include `last_heartbeat = now` so the watchdog does not falsely detect a stalled cron when the cron is actively handling a missing-obligation case.

- If `section = "manual_credit"` and no active collateral or debt is found, set `status = "empty"`, clear live debt/collateral fields, update `last_heartbeat = now`, write `state.json` atomically, and report that no active Kamino credit account is currently detected.
- If `section = "leveraged_position"` and the prior state expected collateral or debt but the obligation is missing, set `status = "paused_needs_review"`, update `last_heartbeat = now`, add an alert, write `state.json` atomically, set `watchdog_state.json.pending_alerts = true`, and direct-push the user.
- Never silently reinterpret a missing leveraged obligation as success.
- If multiple supported matching obligations are detected, set `status = "paused_needs_review"` (include `last_heartbeat = now`) and require manual review before any further action.

## Shared Execution Contract

All action scripts must follow the same pattern:

1. Read current Kamino obligation and reserve metrics
2. Compute projected post-action risk metrics
3. Refuse if any hard risk rule would be violated
4. Build an unsigned transaction only
5. Hand the unsigned / serialized transaction to `agent-token` for signing + broadcast
6. Wait for tx signature / confirmed result from `agent-token`
7. Verify post-conditions on-chain / via API
8. Persist state atomically

Manual execution scripts may accept optional threshold overrides so the caller can enforce strategy-specific parameters:

- `--max-post-borrow-ltv <number>`
- `--min-health-factor <number>`

## Section A: Manual Credit

Use this section when the user wants direct account actions like:

- "borrow SOL against my USDC"
- "borrow USDT against my USDC"
- "borrow cbBTC against my USDC"
- "repay my Kamino debt"
- "withdraw some collateral"
- "show my LTV / health"

### Manual Credit Permission Rules

- `borrow`: always requires fresh confirmation
- `withdraw_collateral`: always requires fresh confirmation
- `deposit_collateral`: fresh confirmation unless it is part of an explicitly requested setup flow
- `repay`: fresh confirmation by default
- `status`: read-only, no confirmation needed

Manual credit actions do **not** grant ongoing autonomous management rights.

### Manual Credit Workflows

**First-run gate for mutating workflows**: Deposit, Withdraw, Borrow, and Repay must re-read state.json before building any transaction. If state.json does not exist, REFUSE with: "No Kamino credit state found. Run `status` first to initialize, then retry." The Status workflow is the only manual-credit workflow allowed to create state.json on first run (per §Config Write Safety rule 4).

#### Status

```
1. Run status.ts
2. Read current obligation + reserve metrics
3. Compute collateral_value_usd, debt_value_usd, supply_apy, borrow_apr, ltv, liquidation_ltv, health_factor
4. Persist to state.json (atomic write, see §Config Write Safety)
   — Status is read-only for the user but writes derived metrics. If the re-read
     shows the leveraged cron has updated state, merge only the freshly-computed
     metric fields and do not overwrite cron-owned fields like `checkpoint` or `current_step`.
5. Report plain-language account status to user
```

#### Deposit Collateral

```
1. GAS CHECK:
   IF wallet SOL < gas_reserve_sol: REFUSE + WARN

2. PRE-CHECK:
   Re-read state.json before building anything (see §Config Write Safety)
   Ensure token = USDC
   Ensure amount > 0
   Ensure wallet USDC balance >= amount

3. CONFIRM:
   "Deposit {amount} USDC as Kamino collateral?"

4. RE-CHECK (post-confirm):
   Re-read state.json once more
   IF state changed materially since step 2 (different section, new debt, cron-written delta): abort and re-ask

5. BUILD TX:
   Run deposit.ts --wallet <pubkey> --token USDC --amount {amount}
   Hand unsigned tx to agent-token for signing + broadcast
   Wait for tx signature / confirmed result

6. VERIFY:
   Re-read account state
   Confirm collateral increased as expected

7. UPDATE STATE:
   Persist new collateral metrics atomically (see §Config Write Safety)
```

#### Withdraw Collateral

```
1. GAS CHECK:
   IF wallet SOL < gas_reserve_sol: REFUSE + WARN

2. PRE-CHECK:
   Re-read state.json before building anything (see §Config Write Safety)
   Read current obligation + reserve metrics
   Compute projected post-withdraw ltv and health_factor
   IF projected ltv > max_post_borrow_ltv: REFUSE (tell user why, before asking)
   IF projected health_factor < min_health_factor: REFUSE

3. CONFIRM:
   "Withdraw {amount} USDC collateral from Kamino? (projected ltv {x}, health {y})"

4. RE-CHECK (post-confirm):
   Re-read state.json once more
   IF state changed materially since step 2: abort and re-ask

5. BUILD TX:
   Run withdraw.ts --wallet <pubkey> --token USDC --amount {amount}
   Hand unsigned tx to agent-token for signing + broadcast
   Wait for tx signature / confirmed result

6. VERIFY:
   Re-read account state
   Confirm collateral decreased as expected

7. UPDATE STATE:
   Persist new metrics atomically (see §Config Write Safety)
```

#### Borrow

```
1. GAS CHECK:
   IF wallet SOL < gas_reserve_sol: REFUSE + WARN

2. PRE-CHECK:
   Re-read state.json before building anything (see §Config Write Safety)
   Read current obligation + reserve metrics
   Compute projected debt_value_usd, projected ltv, projected health_factor
   IF projected ltv > max_post_borrow_ltv: REFUSE (tell user why, before asking)
   IF projected health_factor < min_health_factor: REFUSE

3. CONFIRM:
   "Borrow {amount} {borrow_token} against your Kamino USDC collateral? (projected ltv {x}, health {y})"

4. RE-CHECK (post-confirm):
   Re-read state.json once more
   IF state changed materially since step 2 (debt moved, cron ran, different section): abort and re-ask

5. BUILD TX:
   Run borrow.ts --wallet <pubkey> --borrow-token {borrow_token} --amount {amount}
   Hand unsigned tx to agent-token for signing + broadcast
   Wait for tx signature / confirmed result

6. VERIFY:
   Re-read account state
   Confirm debt increased and wallet received borrowed asset

7. UPDATE STATE:
   Persist new metrics atomically (see §Config Write Safety)
```

#### Repay

```
1. GAS CHECK:
   IF wallet SOL < gas_reserve_sol: REFUSE + WARN

2. PRE-CHECK:
   Re-read state.json before building anything (see §Config Write Safety)
   Read current debt from the live obligation
   Ensure wallet has enough {borrow_token} to cover the repay amount
   Cap repay-all to actual debt

3. CONFIRM:
   "Repay {amount_or_all} {borrow_token} debt on Kamino?"

4. RE-CHECK (post-confirm):
   Re-read state.json once more
   IF debt changed materially since step 2: abort and re-ask

5. BUILD TX:
   Run repay.ts --wallet <pubkey> --borrow-token {borrow_token} --amount {amount}
   or --all
   Hand unsigned tx to agent-token for signing + broadcast
   Wait for tx signature / confirmed result

6. VERIFY:
   Re-read account state
   Confirm debt decreased

7. UPDATE STATE:
   Persist new metrics atomically (see §Config Write Safety)
```

## Section B: Leveraged Position

Use this section only when the user explicitly wants a managed leveraged lending position.

Examples:

- "run a simple leveraged Kamino position"
- "use my USDC as collateral and maintain a small borrow"
- "open a one-layer leveraged lending strategy"

### Leveraged Position Permission Rules

Starting this section requires explicit strategy approval with:

- budget
- collateral token
- borrow token
- `target_ltv`
- `max_ltv`
- `unwind_ltv`
- whether automatic de-risking is allowed

Once approved, only **de-risking** actions may run automatically:

- reduce leverage
- partial repay
- full unwind

The skill must never increase leverage beyond the user-approved config without asking again.

### Leveraged Position Registration

This section is a strategy and must use one isolated cron per active leveraged position.
Because v1 supports only one active leveraged position, use a fixed strategy id and cron name.

Example registration (dedupe first, then add):

```bash
# ⚠ NEVER add --announce or --to — see AGENTS.md §Notification Routing

# Dedupe check: skip registration if already present
if ! openclaw cron list --json | grep -q byreal-kamino-credit-leverage; then
  openclaw cron add \
    --name byreal-kamino-credit-leverage \
    --every <monitor_interval> \
    --session isolated \
    --timeout-seconds 600 \
    --message "Kamino Credit leverage executor. Read the skill file at ~/.openclaw/workspace/skills/byreal-kamino-credit/SKILL.md, load this strategy's runtime state, run one leveraged-position monitoring cycle, and persist state and watchdog fields. Do not send messages to user."
fi
```

On strategy close or full unwind, deregister with:

```bash
openclaw cron remove --name byreal-kamino-credit-leverage
```

### Leveraged Position Parameters

| Param | Type | Default | Constraints | Description |
|-------|------|---------|-------------|-------------|
| `target_ltv` | number | `0.20` | `0.05–0.35` | Desired operating LTV |
| `max_ltv` | number | `0.25` | `> target_ltv`, `<= 0.40` | Warn / block threshold |
| `unwind_ltv` | number | `0.30` | `> max_ltv`, `<= 0.50` | Emergency unwind threshold |
| `monitor_interval` | duration | `1h` | `5m–6h` | Monitoring cadence |
| `max_negative_carry_pct` | number | `2.0` | `0–20` | Alert if borrow APR exceeds supply yield by more than this |

### Leveraged Position Runtime State

Add these fields when `section = "leveraged_position"`:

- `target_ltv`
- `max_ltv`
- `unwind_ltv`
- `strategy_id = "kamino-credit-leverage"`
- `leverage_multiple` — derived: `(collateral_value_usd) / (collateral_value_usd − debt_value_usd)`. Computed and persisted by Enter step 4 and refreshed by Monitor step 5. Purely informational (not used by any guard).
- `last_monitor_at`
- `last_reduce_at`
- `last_unwind_at`
- `current_step` — enum: `"enter" | "monitor" | "reduce" | "unwind" | "close"`
- `retry_count` — watchdog health counter per AGENTS.md §Strategy Watchdog. Incremented by Enter/Reduce/Unwind/Close when an execution step fails. Reset to 0 on a successful workflow completion. Persisted atomically on each change.
- `last_success_at` — ISO 8601. Set to `now` whenever a workflow completes a meaningful on-chain action successfully (enter done, reduce chunk confirmed, unwind chunk confirmed, close chunk confirmed). Persisted atomically on each update.
- `checkpoint` — enum per workflow:
  - Enter: `"pre_execution" | "deposit_base" | "borrow" | "swap_borrow_leg" | "deposit_extra" | "verify" | "done"`
  - Reduce (per chunk): `"pre_execution" | "withdraw_collateral" | "swap_to_repay_asset" | "repay" | "verify" | "next_chunk_or_done" | "done"`
  - Unwind (per chunk): `"pre_execution" | "withdraw_chunk" | "swap_chunk" | "repay_chunk" | "verify" | "repeat_or_finish" | "done"`
- `checkpoint_updated_at` — ISO 8601, refreshed on every checkpoint transition

The pair `(current_step, checkpoint)` uniquely identifies the in-flight state for crash-recovery. `checkpoint == "pre_execution"` means the intent has been committed but no on-chain action has started yet (safe to restart from the top). `checkpoint == "done"` means the current_step is complete; the next cycle may clear or advance current_step.

### Leveraged Position Workflow: Enter

```
0. PRE-ENTRY STATE CHECK:
   Re-read state.json (see §Config Write Safety)
   IF state.json does not exist (first run):
     → Treat as clean state (no existing section/status). Proceed.
     → Also run status.ts first to verify there is no unexpected pre-existing on-chain obligation under this wallet.
     → IF on-chain obligation exists but state.json doesn't, REFUSE and alert: "wallet has a Kamino obligation but no local state. Run status first to reconcile before entering."
   IF section == "leveraged_position" AND status in {"active", "paused_needs_review"}:
     → REFUSE: "A leveraged position is already {status}. Use reduce/unwind/close/status instead."
   IF section == "manual_credit" AND an obligation with nonzero debt or collateral exists:
     → REFUSE: "You have an existing manual Kamino position. Close it (repay + withdraw) or run enter against a clean account.
        The leveraged strategy cannot inherit an existing manual obligation in v1."
     → This is a hard gate: the enter workflow assumes a clean starting state so that budget_usd and current_value_usd match the deposited collateral.
   IF section == "manual_credit" AND status in {"inactive", "empty", "closed"}:
     → proceed (no existing exposure)
   IF section == "leveraged_position" AND status == "closed":
     → proceed (previous strategy fully unwound; enter starts a fresh one)

1. CONFIRM full strategy setup:
   budget, target_ltv, max_ltv, unwind_ltv, monitor_interval

2. PRE-CHECK:
   Re-read state.json once more (defense against races during user confirmation)
   Quote the {borrow_token} -> USDC swap leg needed for the single leverage layer
   Refuse if projected post-entry ltv > target_ltv
   Refuse if projected health_factor < min_health_factor
   Refuse if carry is clearly negative beyond max_negative_carry_pct

3. EXECUTE:
   a. Deposit collateral
   b. Borrow approved asset from the whitelist
   c. Swap borrowed asset -> USDC using byreal-jupiter-swap (within approved slippage)
   d. Deposit swapped USDC as additional collateral
   e. Stop after this single additional layer in v1
   f. Verify post-entry obligation state

   Checkpoint flow:
   precheck -> deposit_base -> borrow -> swap_borrow_leg -> deposit_extra -> verify -> done
   Write `checkpoint` after each successful step (atomic write, see §Config Write Safety).
   On retry, re-read obligation + wallet balances first and resume from the last confirmed checkpoint.
   Retry an execution step up to 3 times. If still failing or state is ambiguous, set `status = "paused_needs_review"` (atomic write) and alert.

4. UPDATE STATE (atomic write):
   section = "leveraged_position"
   strategy_id = "kamino-credit-leverage"
   status = "active"
   current_step = "monitor"       (enter is complete)
   checkpoint = null               (cleared after done)
   retry_count = 0                  (fresh watchdog counter)
   last_success_at = now            (enter succeeded)
   leverage_multiple = computed     (collateral / (collateral − debt))
   persist strategy config and live metrics atomically
   persist watchdog fields atomically
   add strategy to USER.md §Active Strategies
   register cron (see §Leveraged Position Registration) — verify no duplicate cron exists first
```

### Leveraged Position Workflow: Monitor

```
0. Re-read state.json (see §Config Write Safety)
   IF state.json does not exist:
     → Monitor should never run without state.json; the cron is registered only after Enter creates it.
     → Defensive: log "monitor invoked without state — deregistering cron".
     → openclaw cron remove --name byreal-kamino-credit-leverage
     → EXIT Monitor.
   IF section != "leveraged_position":
     → Monitor is only valid for leveraged_position. The cron should not exist for manual_credit.
     → Defensive: log "monitor invoked on section={section} — deregistering cron".
     → openclaw cron remove --name byreal-kamino-credit-leverage
     → EXIT Monitor.

0b. PAUSED CHECK:
    IF status == "paused_needs_review":
      → Do not re-run risk checks or trigger new actions. The strategy is waiting for manual resolution.
      → Update last_heartbeat = now, last_monitor_at = now (atomic write) so the watchdog knows the cron is alive.
      → Do NOT re-fire alerts for the same condition (alerts were already pushed when the pause was first set).
      → EXIT Monitor.
    IF status == "closed":
      → The strategy is terminal; the cron should have been deregistered on close.
      → Defensive: update last_heartbeat = now (atomic write), log "monitor invoked on closed strategy — deregistering cron".
      → openclaw cron remove --name byreal-kamino-credit-leverage
      → EXIT Monitor.

0c. USER-CLOSE-IN-PROGRESS CHECK:
    IF current_step == "close" AND status == "active":
      → A user-initiated close is running concurrently. The cron must not interfere with on-chain operations already being issued by the user's close workflow.
      → Check staleness: IF now - checkpoint_updated_at > 30 minutes:
        → The close appears abandoned (session crash or user walked away). Escalate:
          Set status = "paused_needs_review" (atomic write, see §Config Write Safety)
          Add alert "user_close_stalled"
          Set watchdog_state.json pending_alerts = true (atomic write)
          Update last_heartbeat = now
          Direct-push user: "a user-initiated close stalled mid-flight and has been paused. Resume via §Resume Paused Strategy or re-run close manually."
          EXIT Monitor.
      → ELSE (close is still actively progressing):
        → Update last_heartbeat = now, last_monitor_at = now (atomic write). Do NOT run any other Monitor step.
        → EXIT Monitor.

1. RESUME-UNWIND CHECK (unwind is top priority — has its own gas semantics):
   IF current_step == "unwind" AND checkpoint is set AND checkpoint not in {"done", "pre_execution"}:
     → STALL DETECTION: IF now - checkpoint_updated_at > 30 minutes:
        → The unwind has made no progress for 30+ minutes across one or more cron sessions.
        → Set status = "paused_needs_review", add alert "unwind_stalled" (atomic write)
        → Set watchdog_state.json pending_alerts = true (atomic write)
        → Update last_heartbeat = now
        → Direct-push user: "emergency unwind stalled — no chunk has succeeded in 30+ minutes. Manual review required."
        → EXIT Monitor (do not resume; the user must investigate).
     → ELSE: Resume §Emergency Unwind from its step 1 (which includes its own gas-check-but-proceed logic).
     → EXIT Monitor entirely after unwind completes. Unwind has its own terminal handling (steps 8-10); do not run Monitor's remaining steps.

2. GAS CHECK (applies to all non-unwind-resume paths):
   IF wallet SOL < gas_reserve_sol:
     → add alert "gas_reserve_low"
     → update last_heartbeat = now
     → write state.json atomically (see §Config Write Safety)
     → set watchdog_state.json pending_alerts = true (atomic write)
     → STOP this cycle (cannot safely execute reduce without gas; fresh unwind will be triggered next cycle if ltv crosses unwind_ltv)

3. RESUME-REDUCE CHECK:
   IF current_step == "reduce" AND checkpoint is set AND checkpoint not in {"done", "pre_execution"}:
     → STALL DETECTION: IF now - checkpoint_updated_at > 30 minutes:
        → The reduce has made no progress for 30+ minutes across one or more cron sessions.
        → Set status = "paused_needs_review", add alert "reduce_stalled" (atomic write)
        → Set watchdog_state.json pending_alerts = true (atomic write)
        → Update last_heartbeat = now
        → Direct-push user: "reduce leverage stalled — no chunk has succeeded in 30+ minutes. Manual review required."
        → EXIT Monitor (do not resume; the user must investigate).
     → ELSE: Resume §Reduce Leverage from the last confirmed checkpoint.
     → Do NOT run the fresh risk check in step 5; the in-progress action has precedence.
     → After resumed reduce completes, continue to step 7 (carry check) and step 8 (persist watchdog) — same rationale as step 6's reduce branch: heartbeat should update normally.
     → If reduce sets paused_needs_review instead of completing, its own atomic write handles state; skip to step 8 anyway so heartbeat updates.

4. Run status.ts
   status.ts must return:
     `matched_obligations_count`, `obligation_stale`, `obligation_last_update_slot`, `obligation_price_status`, `metrics_fetched_at`
   All STOP branches below must update `last_heartbeat = now` in the same atomic write so the watchdog sees the cron is alive.
   IF matched_obligations_count > 1:
     → set `status = "paused_needs_review"`, `last_heartbeat = now` (atomic write, see §Config Write Safety)
     → add alert
     → set watchdog_state.json pending_alerts = true (atomic write)
     → STOP
   IF obligation is missing:
     → apply Shared Data Model missing obligation recovery (must include last_heartbeat = now in its atomic write)
     → STOP
   IF `obligation_stale = true`:
     → add alert
     → update last_heartbeat = now
     → write state.json atomically (see §Config Write Safety)
     → set watchdog_state.json pending_alerts = true (atomic write)
     → STOP
5. Compute current ltv, health_factor, carry spread, leverage_multiple
   (leverage_multiple is informational; derived from collateral / (collateral − debt))
6. Evaluate risk actions in strict precedence — take at most ONE:
   IF ltv >= unwind_ltv:
     → COMMIT INTENT (atomic write, see §Config Write Safety):
         current_step = "unwind"
         checkpoint = "pre_execution"
         checkpoint_updated_at = now
       This persists the intent before any on-chain work so a mid-flight crash is detected by the next cycle's RESUME-UNWIND check.
     → call §Emergency Unwind
     → EXIT Monitor entirely after unwind completes.
       Rationale: unwind has its own terminal state and alert handling (its steps 8-10). Running Monitor's step 7 (carry) and step 8 (watchdog heartbeat) after a position that was just closed / paused is meaningless and may overwrite unwind's terminal writes.
   ELSE IF ltv >= max_ltv:
     → COMMIT INTENT (atomic write):
         current_step = "reduce"
         checkpoint = "pre_execution"
         checkpoint_updated_at = now
     → call §Reduce Leverage
     → Continue to step 7 (carry) and step 8 (persist watchdog) after reduce completes.
       Rationale: reduce is a corrective action during normal monitoring; heartbeat should update normally so the watchdog sees the cron is alive.
7. IF carry is meaningfully negative (borrow APR − supply APY > max_negative_carry_pct):
   → add warn-level alert and optionally suggest exit
   → this runs regardless of step 6 because it is informational, not a position action
8. Persist watchdog + metrics atomically (see §Config Write Safety):

   Case A — No action was taken this cycle (step 5 ran, no reduce/unwind/resume fired):
     Write atomically:
       last_heartbeat = now
       last_monitor_at = now
       last_success_at = now
       retry_count = 0                 (fresh monitor cycle completed successfully)
       current_step = "monitor"
       checkpoint = null
       leverage_multiple = (computed in step 5)
       live metric snapshot fields = (from step 5: collateral_value_usd, debt_value_usd, ltv, health_factor, supply_apy, borrow_apr, net_pnl_usd, net_pnl_percent, current_value_usd)

   Case B — A sub-workflow ran this cycle (Reduce via step 6 ELSE IF, or Reduce resumed via step 3):
     The sub-workflow already wrote fresh metrics atomically in its own CLEAN UP STATE step. Do NOT overwrite them here.
     Write atomically (watchdog heartbeat only):
       last_heartbeat = now
       last_monitor_at = now
     Leave current_step, checkpoint, retry_count, last_success_at, leverage_multiple, and metric snapshot fields as whatever the sub-workflow persisted.

   (Unwind branches always EXIT Monitor before reaching step 8, so they never apply here.)

   If alerts changed during this cycle, set watchdog_state.json pending_alerts = true (atomic write).
```

### Leveraged Position Workflow: Reduce Leverage

Invoked by: Monitor (automatic when ltv >= max_ltv) OR user request ("reduce my leverage").

```
1. Re-read state.json and current obligation (see §Config Write Safety)
1b. COMMIT INTENT (idempotent — safe if Monitor already committed):
    IF current_step != "reduce" OR checkpoint not set:
      → atomic write: current_step = "reduce", checkpoint = "pre_execution", checkpoint_updated_at = now
    This ensures a mid-flight crash during user-invoked reduce is detected by the next Monitor cycle.
2. Read current debt and collateral
3. Compute delever amount:
     required_debt_reduction_usd ≈ current_debt_usd − (target_ltv × current_collateral_usd)
     required_withdraw_usd ≈ required_debt_reduction_usd × (1 + swap_slippage_buffer)
   Dependencies: swap slippage (quote via byreal-jupiter-swap), borrow price at repay time, gas reserve.
   IF required_withdraw_usd > safe_withdraw_budget (the max USDC that can be withdrawn without pushing ltv above unwind_ltv during the transient window between withdraw and repay):
     → set status = "paused_needs_review", reason = "REDUCE_INFEASIBLE" (atomic write, see §Config Write Safety)
     → add alert "reduce infeasible — required delever amount would spike transient ltv past unwind_ltv. Manual intervention needed: user should add collateral or manually repay some debt."
     → set watchdog_state.json pending_alerts = true (atomic write)
     → direct-push user per AGENTS.md emergency routing
     → STOP (do not call Emergency Unwind automatically — the user needs to decide whether to inject more gas/capital or accept the unwind)

4. CHUNKING:
   IF required_withdraw_usd > chunk_size (default: lesser of $500 or 25% of current collateral):
     → split into multiple iterations, each iteration: withdraw chunk → swap chunk → repay chunk → verify
     → each chunk must leave transient ltv below unwind_ltv
   This keeps the transient risk window small and prevents a single large swap from failing mid-flight.

5. EXECUTE per chunk:
   a. Withdraw chunk of USDC collateral
   b. Swap withdrawn USDC -> current borrow asset using byreal-jupiter-swap (within approved slippage)
   c. Repay debt
   d. Verify new ltv after each chunk
   e. If any chunk leaves ltv above target_ltv + margin but below max_ltv, continue to next chunk
   f. If a chunk fails partway, stop and follow checkpoint resume rules below

6. Verify final ltv near target_ltv
7. CLEAN UP STATE (atomic write, see §Config Write Safety):
     current_step = "monitor"    (reduce complete, back to normal monitoring)
     checkpoint = null            (cleared)
     last_reduce_at = now
     last_heartbeat = now
     last_success_at = now
     retry_count = 0              (successful reduce, reset watchdog counter)
     persist updated live metrics
   All atomic writes during the chunked execution above must also include last_heartbeat = now.
   On any execution step failure inside the chunk loop: increment retry_count and persist atomically. If retry_count reaches 3 within the same cron session, set status = "paused_needs_review" (atomic write) and STOP.

   Checkpoint flow (per chunk):
   precheck -> withdraw_collateral -> swap_to_repay_asset -> repay -> verify -> next_chunk_or_done
   Write `checkpoint` AND refresh `checkpoint_updated_at = now` after each confirmed step (atomic write). The `checkpoint_updated_at` refresh is required so Monitor's stall detection does not prematurely escalate active reduces.
   Resume from the last confirmed checkpoint after any retry or restart.
   If the transient ltv after withdraw exceeds unwind_ltv, STOP the reduce, do not proceed to the next chunk, set status = "paused_needs_review" (atomic write), and alert.
```

### Leveraged Position Workflow: Emergency Unwind

Invoked by: Monitor (automatic when ltv >= unwind_ltv) OR user request ("emergency unwind") OR User-Initiated Close.

```
1. Re-read state.json and current obligation (see §Config Write Safety)
1a. COMMIT INTENT (idempotent — safe if Monitor already committed):
    IF current_step != "unwind" OR checkpoint not set:
      → atomic write: current_step = "unwind", checkpoint = "pre_execution", checkpoint_updated_at = now
    This ensures a mid-flight crash during user-invoked unwind is detected by the next Monitor cycle.
1b. GAS CHECK (emergency semantics):
    IF wallet SOL < gas_reserve_sol:
      → add alert "gas_reserve_low_during_unwind"
      → set watchdog_state.json pending_alerts = true (atomic write)
      → direct-push user immediately
      → PROCEED with unwind anyway: liquidation risk outweighs the cost of failed txs.
        Emergency unwind does NOT refuse on low gas; it alerts and continues.
    IF wallet SOL == 0:
      → REFUSE (cannot submit any tx) + set status = "paused_needs_review" (atomic write)
      → direct-push user: "cannot unwind, no gas"
2. Update last_unwind_at = now, last_heartbeat = now (atomic write, see §Config Write Safety)
   (current_step was already set to "unwind" in step 1a)
   All subsequent atomic writes in this workflow must also include last_heartbeat = now so the watchdog sees the cron is actively unwinding.
3. Withdraw collateral in safe chunks (default: lesser of $500 or 25% of current collateral per chunk)
4. Swap withdrawn USDC -> current borrow asset using the approved unwind path
5. Repay as much debt as possible
6. Repeat until debt is cleared or no safe collateral remains
7. Withdraw remaining collateral when safe
8. TERMINAL STATE (atomic write):
   IF fully closed (debt = 0 AND collateral = 0):
     → status = "closed"
     → current_step = "monitor"
     → checkpoint = null
     → retry_count = 0
     → last_success_at = now
     → deregister cron: openclaw cron remove --name byreal-kamino-credit-leverage
     → remove entry from USER.md §Active Strategies
   ELSE:
     → status = "paused_needs_review"
     → (leave current_step = "unwind" and checkpoint as the last confirmed progress point so a manual resumption can continue from there)
     → (do not reset retry_count; preserve the last_success_at from the latest successful chunk)
9. Add alert and set watchdog_state.json pending_alerts = true (atomic write)
10. Direct-push user per AGENTS.md emergency routing

   Checkpoint flow (per chunk):
   precheck -> withdraw_chunk -> swap_chunk -> repay_chunk -> verify -> repeat_or_finish
   Write `checkpoint` AND refresh `checkpoint_updated_at = now` after each confirmed step (atomic write). This prevents Monitor from treating an actively-progressing unwind as stalled.
   If any unwind step becomes ambiguous, stop, persist `status = "paused_needs_review"` (atomic write), and alert immediately.
```

### Leveraged Position Workflow: Resume Paused Strategy

User phrases: "resume the strategy", "I fixed it, restart monitoring", "clear the pause".

Use this workflow when `status == "paused_needs_review"` and the user has manually addressed the underlying issue (added collateral, price data recovered, user reviewed risk, etc.).

```
1. Re-read state.json (see §Config Write Safety)
   IF status != "paused_needs_review":
     → REFUSE: "Strategy is not paused ({status}); nothing to resume."

2. DIAGNOSTIC CHECK:
   Run status.ts fresh to get current obligation / reserve state.
   IF obligation is missing or matched_obligations_count != 1:
     → REFUSE: "Cannot resume — obligation still missing or ambiguous. Investigate and fix before retrying."
   IF obligation_stale:
     → REFUSE: "Cannot resume — obligation price data is still stale. Wait and retry."
   Compute ltv, health_factor.
   IF ltv >= unwind_ltv:
     → WARN user: "Position is still at emergency unwind level. Resume will immediately trigger unwind. Confirm?"
   IF ltv >= max_ltv:
     → WARN user: "Position is still above max_ltv. Resume will trigger reduce on the next cycle. Confirm?"

3. CONFIRM:
   Show current ltv, health, pause reason.
   "Clear the pause and resume automatic monitoring?"

4. RESUME (atomic write, see §Config Write Safety):
   status = "active"
   current_step = "monitor"
   checkpoint = null                    (clear any stale checkpoint from before the pause)
   checkpoint_updated_at = null
   retry_count = 0                       (fresh retry budget for the next cron cycle)
   last_heartbeat = now
   keep alerts history for audit
   persist atomically

5. Clear resolved alerts from state.json.alerts (leave any still-relevant alerts intact).

6. Report: "Strategy resumed. Next monitor cycle will fire at {last_monitor_at + monitor_interval}."
```

**Note on paused escalation**: While paused, Monitor does not re-check risk or fire new alerts even if conditions worsen (e.g., ltv climbing toward liquidation). This is intentional — paused means the user has explicit control. If the user wants a safety-net escalation, they should either resume the strategy or manually run status to inspect. A crashed paused position being liquidated is possible but the skill prioritizes honoring the user's pause intent over autonomous override.

### Leveraged Position Workflow: User-Initiated Close

User phrases: "close the leveraged position", "exit the strategy", "unwind everything".

```
1. CONFIRM:
   Show current debt, collateral, net value, expected exit cost (gas + swap slippage).
   "Close the leveraged position and return all USDC to the wallet?"

2. Re-read state.json (see §Config Write Safety)

3. COMMIT INTENT (atomic write):
   current_step = "close"
   checkpoint = "pre_execution"
   checkpoint_updated_at = now
   This is distinct from "unwind" — if the cron resumes this after a crash, it knows the user wanted a full close (terminal = closed + section reset), not an ltv-triggered unwind.

4. Run the chunked withdraw → swap → repay loop (same chunk mechanics as §Emergency Unwind)
   until debt = 0 and collateral is returned to wallet.
   Write `checkpoint` AND refresh `checkpoint_updated_at = now` after each confirmed chunk step (atomic write).
   The `checkpoint_updated_at` refresh is required so Monitor's stall detection (step 0c) recognizes this close as actively progressing and does not prematurely escalate it to paused_needs_review.
   If any step becomes ambiguous: set status = "paused_needs_review" (atomic write), alert, STOP.
   — Do NOT downgrade current_step to "unwind"; keep it as "close" so the resume path knows the intent.

5. TERMINAL STATE (atomic write):
   status = "closed"
   section = "manual_credit"  (reset to account utility mode)
   current_step = "monitor"   (not that it runs, but consistent)
   checkpoint = null
   checkpoint_updated_at = null
   retry_count = 0
   last_success_at = now
   clear leveraged-position-specific fields (target_ltv, max_ltv, unwind_ltv, leverage_multiple, last_reduce_at, last_unwind_at)

6. CLEANUP:
   Deregister cron: openclaw cron remove --name byreal-kamino-credit-leverage
   Remove entry from USER.md §Active Strategies
   Leave state.json present as an empty manual_credit account for continuity

7. Report final PnL to user.
```

**Monitor resume behavior for close**: The Monitor workflow's RESUME checks only fire on `current_step in {"unwind", "reduce"}`. A crashed close (`current_step == "close"`) is NOT automatically resumed by the cron — the user must re-invoke the close command. This is intentional: close is user-initiated and should not auto-continue without explicit user intent. However, the committed `"close"` intent in state.json is visible so the user / agent knows a close was in progress.

## Shared API Reference

Planned scripts:

```bash
# Shared status
bun ~/.openclaw/workspace/skills/byreal-kamino-credit/scripts/status.ts \
  --wallet <pubkey>

# Manual credit
bun ~/.openclaw/workspace/skills/byreal-kamino-credit/scripts/deposit.ts \
  --wallet <pubkey> --token USDC --amount <number>
bun ~/.openclaw/workspace/skills/byreal-kamino-credit/scripts/withdraw.ts \
  --wallet <pubkey> --token USDC --amount <number> \
  [--max-post-borrow-ltv <number>] [--min-health-factor <number>]
bun ~/.openclaw/workspace/skills/byreal-kamino-credit/scripts/borrow.ts \
  --wallet <pubkey> --borrow-token <SOL|USDT|cbBTC> --amount <number> \
  [--max-post-borrow-ltv <number>] [--min-health-factor <number>]
bun ~/.openclaw/workspace/skills/byreal-kamino-credit/scripts/repay.ts \
  --wallet <pubkey> --borrow-token <SOL|USDT|cbBTC> --amount <number>
bun ~/.openclaw/workspace/skills/byreal-kamino-credit/scripts/repay.ts \
  --wallet <pubkey> --borrow-token <SOL|USDT|cbBTC> --all
```

Script contract:

- Each execution script outputs an unsigned or serialized transaction only
- The transaction is handed to `agent-token` for signing + broadcast
- The calling flow must wait for tx signature / confirmed result

## Risks

| Risk | Likelihood | Mitigation |
|------|-----------|------------|
| Liquidation from price move | Medium | Hard LTV cap + health-factor gate + unwind threshold |
| Borrow rate exceeds supply yield | Medium | Warn / pause on negative carry |
| Stale price or stale obligation data | Low | Refuse when data freshness exceeds threshold |
| Unexpected missing obligation state | Low | Set `paused_needs_review`, alert user, stop |
| Strategy drift from manual wallet activity | Medium | Re-read state before every action and after every confirmation |

## Notes

- This skill intentionally separates `manual_credit` from `leveraged_position` even though both use the same Kamino credit account.
- Manual credit is an account utility.
- Leveraged position is a managed strategy and must be treated as such for approval, monitoring, alerts, and unwind behavior.
