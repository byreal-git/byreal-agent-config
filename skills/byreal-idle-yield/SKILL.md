---
name: byreal-idle-yield
version: 0.1.0
description: "Park idle USDC in Kamino Lend to earn yield between strategy deployments. Trigger on: 'earn yield on idle funds', 'park my USDC', 'deposit to Kamino', 'check lending status', 'withdraw from lending', 'idle yield', 'lending APY', 'idle assets', 'earn interest', 'put idle cash to work', 'passive yield', 'unused funds earning', 'stop idle yield', 'disable idle yield'."
---

# Skill: Idle Yield

> Park idle USDC in Kamino Lend to earn yield while not deployed in LP strategies.
> Prevents capital from sitting at 0% APY between strategy deployments.
>
> **Depends on**: AGENTS.md §User Permission Model (new protocol = fresh confirmation), §Risk Limits, §Capital Awareness.

## When to Use

- User explicitly requests to earn yield on idle funds
- Proactive suggestion: wallet has >$50 USDC idle for >24h AND user has NOT opted out (see §Opt-In / Opt-Out)
- After emergency exit: funds sitting in wallet (requires user confirmation before depositing)

## Opt-In / Opt-Out

Idle yield requires explicit user approval before first deposit. The Agent may **suggest once** when idle funds are detected, but must respect the user's decision:

| `status` in state.json | Behavior |
|------------------------|----------|
| (no file) | First detection → suggest once. User says yes → deposit. User says no → create state.json with `status: "dismissed"`. |
| `dismissed` | Do not suggest again. Only activate if user explicitly asks. |
| `active` | Normal operation — session refresh, auto-withdraw, etc. |
| `empty` | Previous deposit fully withdrawn. May suggest again if funds idle >24h. |
| `opted_out` | User explicitly said "stop idle yield" / "don't suggest this". Never suggest or activate. Only clear if user explicitly asks to re-enable. |

**"Stop idle yield"**: If user has an active deposit → withdraw all, then set `status: "opted_out"`. If no deposit → set `status: "opted_out"` directly.

## Supported Protocols

| Protocol | Asset | Type | Expected APY | Risk |
|----------|-------|------|-------------|------|
| Kamino Lend | USDC | Lending | 4-10% | Low — Kamino ecosystem |
<!-- Phase 2
| Lulo (aggregator) | USDC, SOL | Best-rate lending | 5-15% | Low — auto-routes to highest yield |
| Marginfi | USDC, SOL | Lending | 5-12% | Low — audited, large TVL |
-->

> Protocol list is **not auto-expandable**. Adding a new protocol requires updating this file + user confirmation.

## Parameters

| Param | Type | Default | Constraints | Description |
|-------|------|---------|-------------|-------------|
| `min_idle_usd` | number | `50` | `≥ 10` | Minimum idle balance to trigger |
| `min_idle_hours` | number | `24` | `≥ 1` | How long funds must be idle before deploying |
| `protocol` | enum | `kamino` | `kamino` | Lending protocol. <!-- Phase 2: lulo, marginfi --> |
| `reserve_usd` | number | `20` | `≥ 5` | Always keep this much liquid for gas + quick entry |
| `max_deposit_pct` | number | `90` | `1–100` | Max % of idle funds to deposit |
| `auto_withdraw_on_strategy` | bool | `true` | — | Auto-withdraw when a strategy needs capital |

## Runtime State

Config path: `~/.openclaw/workspace/configs/idle-yield/state.json`

Create the directory if missing (`mkdir -p ~/.openclaw/workspace/configs/idle-yield`).

When idle yield has an active deposit, persist a standard performance snapshot so AGENTS.md §Strategy Watchdog (via watchdog's `configs/` directory scan) can observe health and include it in daily/weekly reports:

```json
{
  "strategy_id": "idle-yield",
  "strategy_name": "Idle Yield — Kamino Lend",
  "status": "active",
  "budget_usd": 100,
  "current_value_usd": 102.5,
  "net_pnl_usd": 2.5,
  "net_pnl_percent": 2.5,
  "total_fees_earned_usd": 2.5,
  "total_costs_usd": 0.002,
  "effective_apy": 6.2,
  "days_active": 14,
  "last_heartbeat": "2026-04-09T00:00:00Z",
  "last_report_at": "2026-04-09T00:00:00Z",
  "alerts": [],
  "deposited_at": "2026-03-26T00:00:00Z",
  "low_apy_since": null,
  "idle_since": null
}
```

**Status values**: `active`, `empty`, `dismissed`, `opted_out`, `paused_needs_review`.

**Write config (atomic)**: write to `state.json.tmp`, then `mv` to `state.json`.

**Accumulation rules**:
- **Additional deposit**: `budget_usd += new_amount`. Keep original `deposited_at`.
- **Partial withdrawal**: `budget_usd -= withdrawn_amount`. If remaining deposit < `min_idle_usd`, withdraw all instead (gas cost of maintaining tiny position outweighs yield).
- **Full withdrawal**: set `status: "empty"`, `current_value_usd: 0`, `budget_usd: 0`.
- **Gas costs**: After each deposit/withdraw tx, add estimated gas cost (~0.001 SOL in USD) to `total_costs_usd`.

**Low APY tracking**:
- `low_apy_since`: ISO timestamp of when APY first dropped below 1%, or `null`.
- On each status check: if `apy_percent < 1` and `low_apy_since` is null → set to now. If `apy_percent >= 1` → reset to null.
- Alert when `low_apy_since` is non-null and > 7 days ago.

**Idle tracking**:
- `idle_since`: ISO timestamp of when wallet idle USDC first exceeded `min_idle_usd` after subtracting `deployed_in_strategies` and `reserve_usd`, or `null`.
- If idle balance stays above threshold continuously, keep the original `idle_since`.
- If idle balance falls below threshold or funds are deposited into Kamino, reset `idle_since = null`.
- Only suggest deposit when `idle_since` is non-null and older than `min_idle_hours`.

**Alert format** (written to `alerts` array):
```json
{"type": "low_apy", "message": "Yield below 1% for 7+ days", "since": "<ISO>"}
```

When an alert is added or changed, also update `watchdog_state.json` → set `pending_alerts: true` (atomic write) so watchdog Stage 1 detects it promptly.

**Update timing**:
- After deposit: create/update config with `budget_usd`, `deposited_at`, `status: "active"`
- After withdraw: update config, or set `status: "empty"` if fully withdrawn
- Every session with an active deposit: run `status.ts`, refresh `current_value_usd`, `effective_apy`, `net_pnl_*`, `low_apy_since`, `last_heartbeat`, `last_report_at`
- Every session with no active deposit: refresh `idle_since` based on current idle balance

No standalone cron needed — lending interest accrues slowly, so a few hours of staleness between sessions is acceptable. Watchdog reads the last written snapshot.

## Decision Logic

### Workflow: Session Startup

On every session startup:

```
1. Read configs/idle-yield/state.json
   IF not exists:
     Measure current idle USDC balance
     IF idle_balance >= min_idle_usd:
       Create state.json with status: "empty", idle_since: now - min_idle_hours
       Suggest deposit immediately (see Workflow: Proactive Suggestion)
       STOP idle-yield startup for this session after the suggestion
     IF idle_balance < min_idle_usd: SKIP idle yield
   IF status = "opted_out" or status = "dismissed": SKIP idle yield entirely

2. IF status = "active":
   a. Run status.ts → get current deposited_value, apy_percent
   b. IF status.ts returns no position:
      IF prior budget_usd > 0:
        → Set status = "paused_needs_review"
        → Add alert: {"type":"position_missing","message":"Idle yield position not found while state was active"}
        → Write updated state.json atomically
        → Set watchdog_state.json pending_alerts = true (atomic write)
        → Direct-push user per AGENTS.md emergency routing
        → STOP normal idle-yield refresh until reviewed
      IF prior budget_usd = 0:
        → Set status = "empty"
        → Remove from USER.md §Active Strategies
        → Write updated state.json atomically
        → STOP
   c. Update state.json:
      current_value_usd, net_pnl_*, effective_apy, last_heartbeat = now, last_report_at = now
   d. Check low_apy_since:
      IF apy_percent < 1 AND low_apy_since is null → set low_apy_since = now
      IF apy_percent >= 1 → reset low_apy_since = null, clear low_apy alert from alerts[]
      IF low_apy_since > 7 days:
        → Write alert to state.json alerts[]
        → Set watchdog_state.json pending_alerts = true (atomic write)
        → Do NOT direct-push. Watchdog delivers this WARN-level alert per AGENTS.md §Notification Routing.

3. IF status = "empty":
   Check current idle balance
   IF idle_balance >= min_idle_usd:
     IF idle_since is null → set idle_since = now
     IF now - idle_since >= min_idle_hours → suggest deposit (see Workflow: Proactive Suggestion)
   IF idle_balance < min_idle_usd:
     set idle_since = null
   Persist updated idle_since to state.json (atomic write)
```

### Workflow: Proactive Suggestion

When idle funds detected and user has NOT opted out:

```
1. IF state.json status = "dismissed" or "opted_out": do NOT suggest
1b. IF idle_since is null or now - idle_since < min_idle_hours: do NOT suggest yet
2. Suggest naturally in conversation (not as an interrupt):
   "You have ${idle_balance} USDC that's been sitting idle.
    I can put it to work earning ~{apy}% interest — withdraw anytime you need it.
    Want me to set it up?"
3. User says yes → Workflow: Deposit
4. User says no → Write state.json with status: "dismissed"
   Do not suggest again in this or future sessions.
   (User can still activate manually by asking.)
```

### Workflow: User Status Query

When user asks about idle yield status / earnings / how their money is doing:

```
1. Run status.ts → get current data
2. Read state.json for budget_usd, deposited_at
3. IF state.json status = "active" AND status.ts returns no position:
   IF prior budget_usd > 0:
     → Set status = "paused_needs_review"
     → Add alert: {"type":"position_missing","message":"Idle yield position not found while state was active"}
     → Write updated state.json atomically
     → Set watchdog_state.json pending_alerts = true (atomic write)
     → Tell user the Kamino position could not be found and needs review
     → STOP
   IF prior budget_usd = 0:
     → Set status = "empty"
     → Remove from USER.md §Active Strategies
     → Write updated state.json atomically
     → Tell user no active idle-yield position is currently detected
     → STOP
4. Update state.json (atomic write):
   current_value_usd, effective_apy, net_pnl_*, last_heartbeat = now, last_report_at = now
   Check and update low_apy_since (same logic as Session Startup step 2d)
5. Report in plain language:
   "Your idle funds: ${current_value_usd} USDC
    You deposited ${budget_usd} USDC {days_active} days ago
    Earned so far: +${net_pnl_usd} USDC ({effective_apy}% annual rate)"
```

### Workflow: Deposit

```
0. DEPENDENCY CHECK:
   IF scripts/node_modules not exists:
     cd ~/.openclaw/workspace/skills/byreal-idle-yield/scripts/ && bun install

0b. GAS CHECK:
   IF wallet SOL < 0.01 SOL: SKIP + WARN "Gas reserve below minimum (AGENTS.md §Risk Limits)"

1. CHECK IDLE:
   idle_balance = wallet USDC balance - deployed_in_strategies - reserve_usd
   IF idle_balance < min_idle_usd: SKIP

2. CONFIRM — require user approval:
   "You have ${idle_balance} USDC idle.
    Deposit into lending for ~{apy}% annual interest?
    I'll keep ${reserve_usd} liquid. Auto-withdraw when needed for strategies.
    [Yes] [No]"

3. DEPOSIT:
   deposit_amount = min(idle_balance * max_deposit_pct / 100, idle_balance)
   IF deposit_amount < min_idle_usd: SKIP
   (idle_balance already excludes reserve_usd, so do NOT subtract reserve again)
   Run: bun ~/.openclaw/workspace/skills/byreal-idle-yield/scripts/deposit.ts \
     --wallet <wallet_pubkey> --token USDC --amount {deposit_amount}
   Hand unsigned tx to agent-token for signing + broadcast
   Wait for tx signature / confirmed result from agent-token
   Verify: check balance after tx confirms (TOOLS.md §Post-Transaction Verification)

4. UPDATE STATE:
   Write configs/idle-yield/state.json (atomic):
     budget_usd += deposit_amount
     deposited_at = now (ONLY if first deposit — do NOT overwrite on additional deposits)
     idle_since = null
     status = "active"
     last_heartbeat = now
     total_costs_usd += gas cost
   Add to USER.md §Active Strategies if not present
   RECORD in memory: { protocol: "kamino", amount, deposited_at, tx_signature }

5. CONFIRM TO USER:
   "Done! ${deposit_amount} USDC is now earning ~{apy}% interest.
    I'll auto-withdraw if your strategies need the funds."
```

### Workflow: Withdraw

```
1. Run: bun ~/.openclaw/workspace/skills/byreal-idle-yield/scripts/withdraw.ts \
     --wallet <wallet_pubkey> --token USDC --amount {needed_amount}
   (or --all for full withdrawal)
   IF partial AND remaining deposit < min_idle_usd: withdraw --all instead
   Hand unsigned tx to agent-token for signing + broadcast
   Wait for tx signature / confirmed result from agent-token
   Verify: check balance after tx confirms

2. UPDATE STATE:
   IF partial: budget_usd -= withdrawn_amount, update current_value_usd
   IF full:
     status = "empty"
     budget_usd = 0
     current_value_usd = 0
     low_apy_since = null
     remove low_apy alert from alerts[]
   total_costs_usd += gas cost
   last_heartbeat = now
   Remove from USER.md §Active Strategies if status = "empty"

3. REPORT:
   "Withdrew ${amount} USDC from lending.
    You earned ${yield} USDC over {days_active} days ({effective_apy}% annual rate)."
```

### Workflow: Auto-Withdraw (strategy needs capital)

When a strategy needs capital and wallet balance is insufficient (see AGENTS.md §Capital Awareness):

```
IF auto_withdraw_on_strategy = true:
  Withdraw needed amount automatically (no user confirmation needed)
  → follow Withdraw workflow
  → NOTIFY user after completion:
    "Auto-withdrew ${amount} USDC from lending for your {strategy_name}.
     You earned ${yield} USDC in interest."

IF auto_withdraw_on_strategy = false:
  Ask user: "Your {strategy_name} needs ${amount} USDC but wallet only has ${wallet_balance}.
    You have ${idle_value} USDC earning interest. Withdraw to fund the strategy?"
  → on confirmation: follow Withdraw workflow
```

### Workflow: Stop / Opt-Out

When user says "stop idle yield", "disable idle yield", "don't suggest this anymore":

```
IF status = "active":
  1. Withdraw all → follow Withdraw workflow
  2. Set status = "opted_out"
  3. low_apy_since = null, remove low_apy alert from alerts[]
  4. Write updated state.json atomically
IF status != "active":
  1. Set status = "opted_out"
  2. low_apy_since = null, remove low_apy alert from alerts[]
  3. Write updated state.json atomically

Confirm: "Idle yield stopped. I won't suggest it again unless you ask."
```

To re-enable: user explicitly says "enable idle yield" / "start idle yield again" → reset status, follow Deposit workflow.

## API Reference

```bash
# Deposit
bun ~/.openclaw/workspace/skills/byreal-idle-yield/scripts/deposit.ts \
  --wallet <pubkey> --token USDC --amount <number>
# → stdout: { action, token, amount, reserve, apy_percent, tx }

# Withdraw
bun ~/.openclaw/workspace/skills/byreal-idle-yield/scripts/withdraw.ts \
  --wallet <pubkey> --token USDC --amount <number>
bun ~/.openclaw/workspace/skills/byreal-idle-yield/scripts/withdraw.ts \
  --wallet <pubkey> --token USDC --all
# → stdout: { action, token, amount, reserve, requested, tx }

# Status
bun ~/.openclaw/workspace/skills/byreal-idle-yield/scripts/status.ts \
  --wallet <pubkey>
# → stdout: { positions: [{ token, deposited_value, apy_percent }] }
# tx field = unsigned base64 transaction → hand to agent-token for signing + broadcast
```
