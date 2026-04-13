---
name: byreal-watchdog
version: 0.1.0
description: "Notification aggregator — the single delivery layer between strategy crons and the user. Reads all strategy watchdog states, respects USER.md notification preferences (every_action / summary_only / errors_only), and delivers aggregated reports. Owns Daily/Weekly report delivery. Use when user wants to change notification frequency, mute or unmute pushes, stop receiving updates, switch to daily summary only, see all strategy status at once, set per-strategy notification overrides, or complains about too many messages."
---

# Skill: Byreal Watchdog

> Notification aggregator and delivery layer. Decouples strategy execution from user-facing notifications.
>
> **Depends on**: AGENTS.md §Notification Routing, §Strategy Watchdog, §Report Schedule, §Platform Formatting.

## Watchdog State

Location: `~/.openclaw/workspace/watchdog_state.json`

```json
{
  "pending_alerts": false,
  "notify_interval": "1h",
  "mute": false,
  "last_heartbeat": "<ISO 8601 timestamp>",
  "last_self_check": "<ISO 8601 timestamp>",
  "last_report_at": "<ISO 8601 timestamp>",
  "last_seen_alerts": {
    "<strategy_id>": {
      "fingerprint": "w1e0c0",
      "first_seen_at": "<ISO 8601 timestamp>",
      "last_notified_at": "<ISO 8601 timestamp>"
    }
  }
}
```

---

## Cron Registration

Watchdog is the **only** cron that uses `--announce` — strategy crons are forbidden from using it (see AGENTS.md §Notification Routing). Without `--announce`, cron session output never reaches the user.

```bash
# Watchdog is the ONLY cron that uses --announce (it delivers notifications)
openclaw cron add \
  --name byreal-watchdog \
  --every <notify_interval> \
  --session isolated \
  --timeout-seconds 300 \
  --announce \
  --to <notification_channel_id> \
  --message "Watchdog quick check. Step 1: Read ONLY ~/.openclaw/workspace/watchdog_state.json and USER.md §Notification Channel + §Language. Step 2: Check pending_alerts flag and Notify On preference. If mute=true and pending_alerts=false → write last_heartbeat and end session. If errors_only and pending_alerts=false → write last_heartbeat and end. If summary_only and pending_alerts=false and not in report window → write last_heartbeat and end. If 24h since last_self_check → proceed to Step 4. If every_action → proceed to Step 4. If pending_alerts=true → go to Step 3. Step 3: ALERT COOLDOWN CHECK. Scan ~/.openclaw/workspace/configs/ for strategy state JSON files. Find EVERY strategy that has a non-empty alerts array. Check each one against last_seen_alerts in watchdog_state.json, one by one: (a) If the strategy_id is NOT in last_seen_alerts → this is a NEW alert. Stop checking. Proceed to Step 4 immediately. (b) If the strategy_id IS in last_seen_alerts but last_notified_at is 4 or more hours ago → cooldown expired. Stop checking. Proceed to Step 4 immediately. (c) If the strategy_id IS in last_seen_alerts AND last_notified_at is less than 4 hours ago → this one is in cooldown. Continue to the next strategy. After checking every strategy: if you never hit (a) or (b), all alerts are in cooldown → SUPPRESS. Write last_heartbeat, set pending_alerts=false, end session. Do NOT read the skill file. Do NOT send any notification. Step 4 (full push): NOW read the full skill at ~/.openclaw/workspace/skills/byreal-watchdog/SKILL.md, read all strategy states, compose and send notification per the skill's workflow. ALL output MUST use the language from Step 1."
```

Default `notify_interval` by preference: `every_action` → 1h, `summary_only` → 1h, `errors_only` → 4h.

---

## Cron Workflow (Stage 2)

Stage 1 is handled by the cron `--message` above. If you are reading this file, you are in Stage 2 — a push is needed.

```
1. Read USER.md §Language → set output_lang for this entire session.
   Cron sessions have no user message to detect from — this field is mandatory.

2. Discover active strategies:
     a. Read USER.md §Active Strategies table
     b. Scan configs/ directory for JSON files
     c. Merge (union) both lists
   Read each strategy's standard watchdog fields (AGENTS.md §Strategy Watchdog).

3. Alert tracking update:
     FOR each strategy with non-empty alerts:
       Count alerts by severity → build fingerprint "w{warn}e{error}c{critical}"
       SET last_seen_alerts[strategy_id] = {
         fingerprint: current_fingerprint,
         first_seen_at: existing.first_seen_at OR now (keep original if already tracked),
         last_notified_at: now
       }
       → Queue alerts for push (even if mute — alerts bypass mute)
     FOR each strategy_id in last_seen_alerts:
       IF that strategy currently has zero alerts:
         → DELETE from last_seen_alerts (condition recovered)

4. Routine push (skipped if mute):
     Determine effective preference per strategy:
       effective_pref = strategy.notify_on || USER.md global Notify On

     IF effective_pref == every_action:
       → Aggregate all strategy states into a single message, push
     IF effective_pref == summary_only:
       → Check if now falls within Report Schedule daily/weekly window
       → IF daily window: compose daily report
           (portfolio value, total PnL, per-strategy PnL + status + alerts, gas reserve)
       → IF weekly window: compose weekly report
           (adds 7-day trend, best/worst strategy, effective APY, recommendations)
       → Data sources: latest watchdog state (real-time) + memory/YYYY-MM-DD.md (execution history)
     IF effective_pref == errors_only:
       → Only push alerts (already handled in step 3)

5. 24h self-check:
     IF now - last_self_check > 24h:
       → Append to push message (or send standalone):
         "Watchdog active, monitoring N strategies."
       → Fires even in mute mode
       → Update last_self_check

6. Format per AGENTS.md §Platform Formatting, using output_lang from Step 1.

7. Send via configured notification channel

8. Update watchdog_state.json (atomic write: .tmp then mv):
     last_heartbeat = now
     last_report_at = now (if push was sent)
     pending_alerts = false
     last_seen_alerts = updated map
```

---

## User Commands

| User Says | Action | Details |
|-----------|--------|---------|
| "Stop notifications" / "Mute" | Set `mute = true` | Cron continues running. Distinct from `errors_only` — mute silences even routine error aggregation. |
| "Resume notifications" / "Unmute" | Set `mute = false` | Pushes resume per current Notify On preference. |
| "Push every 4 hours" | Update cron `--every 4h` + `notify_interval` | Strategy monitoring frequency is unaffected. |
| "Only send errors" | Update USER.md `Notify On` → `errors_only` | Adjust cron frequency to `4h`. |
| "DCA errors only, LP every action" | Set per-strategy `notify_on` overrides | Each strategy's config/runtime state gets its own `notify_on` field. Overrides global preference. |
| "Show me status now" | Immediately run Stage 2 | Does not change cron settings. |
