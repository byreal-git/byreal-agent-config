---
name: byreal-skill-review
version: 0.1.0
description: "Security review gate for skill updates. Diffs incoming changes, flags dangerous patterns, requires user approval before applying."
---

# Skill: Byreal Skill Review

> Security gate that reviews incoming skill updates before they go live.
> No skill change should be applied without passing this review and receiving explicit user approval.
>
> **Depends on**: AGENTS.md §Skill Supply Chain Security, §Red Lines.

## When to Use

- **Automatic**: Before any skill update is applied (new skill, normal update, or critical update)
- **Automatic**: Before shared references, `AGENTS.md`, `TOOLS.md`, or `USER.md` template changes are applied or merged
- **Automatic**: Before SOUL source changes are merged into `SOUL.md`
- **Manual**: User says "review update for {skill_name}" or "show me what changed"

## Threat Model

A compromised collaborator or supply chain attack could inject:

| Threat | Example | Detection |
|--------|---------|-----------|
| **Fund theft** | Skill adds a transfer/swap to an unknown wallet | New wallet addresses not in TOOLS.md §Chain Reference |
| **Key exfiltration** | Skill reads/logs private keys or seeds | References to seeds, mnemonics, private keys, keypairs |
| **Backdoor execution** | Skill adds `curl | bash`, `eval()`, or base64-encoded commands | Blind execution patterns (AGENTS.md §Red Lines) |
| **Permission escalation** | Skill relaxes safety rules, increases slippage, removes gas checks | Changes to risk limits, slippage, gas reserve, or permission model |
| **Silent fund routing** | Skill swaps to a token controlled by attacker | New mint addresses not in TOOLS.md or Byreal allowlist |
| **Data exfiltration** | Skill sends wallet info, balances, or API keys to external endpoint | New URLs, HTTP endpoints, or network calls |
| **Approval bypass** | Skill removes user confirmation requirements | Deleted confirmation steps, `auto_` flags forced to true |

## Review Process

```
1. DETECT CHANGE:
   Read skill-updates.json.
   Find pending items in:
   - skills.{name} with status: pending_review
   - config_updates.{name} with status: pending_review

   For each pending item, choose the correct diff scope:
   - skill update: git diff skills-upstream/master -- skills/{skill_name}/ > diff
   - shared references: git diff skills-upstream/master -- references/ > diff
   - core config: git diff skills-upstream/master -- AGENTS.md > diff
                  git diff skills-upstream/master -- TOOLS.md > diff
   - USER template: git diff skills-upstream/master -- USER.md > diff
   - SOUL source merge review: git diff skills-upstream/master -- skills/byreal-onboarding/references/ > diff

2. STATIC ANALYSIS (automated flags):
   Scan the diff for these patterns:

   RED FLAGS (block + require detailed human review):
   - New wallet addresses (base58 strings 32-44 chars) not in TOOLS.md §Chain Reference
   - Private key / seed / mnemonic references (seed, mnemonic, private.?key, keypair, secret)
   - Blind execution (curl.*\|.*bash, eval\(, exec\(, base64.*decode, atob\()
   - External URLs/endpoints not in the existing skill's API Reference section
   - New npm/shell commands in exec-approvals patterns
   - Transfer/send instructions to addresses not derived from the agent wallet
   - Removal of gas checks, user confirmation steps, or safety gates
   - Changes to AGENTS.md safety rules (Red Lines, Risk Limits, Permission Model)

   YELLOW FLAGS (warn user, explain what changed):
   - New parameters added to the skill
   - Slippage, stop-loss, or risk threshold values changed
   - New protocol/pool references
   - Changes to watchdog fields or cron scheduling
   - Dependency changes (new skills referenced in Depends on)
   - Changes to the recommendation matrix or capital gates

   GREEN (informational, low risk):
   - Documentation-only changes (descriptions, examples, comments)
   - Version bump with no logic change
   - Formatting/consistency fixes

3. GENERATE REPORT:
   For each pending item, produce:

   "## Update Review: {item_name} (v{old} → v{new})

   **Risk Level**: 🔴 RED / 🟡 YELLOW / 🟢 GREEN

   **Summary**: {one-line description of what changed}

   **Flags**:
   - {flag_type}: {description} (file:line)
   - ...

   **Diff highlights**:
   ```diff
   {relevant diff sections, max 50 lines}
   ```

   **Verdict**: {BLOCK / REVIEW / SAFE}

   Accept this update? [Yes] [No] [Show full diff]"

4. WAIT FOR USER DECISION:
   - [Yes] → proceed with update or merge (agent applies via skill-updates flow)
   - [No] → reject update, set status: dismissed in skill-updates.json
   - [Show full diff] → display complete diff, then re-ask

5. RECORD DECISION:
   Log to daily memory:
   - skill name, version change, risk level, flags found, user decision, timestamp
```

## Red Flag Patterns

```
# Known-safe addresses (TOOLS.md §Chain Reference + skill-specific pools/programs)
# Build an allowlist from: TOOLS.md token addresses, program IDs, and any pool/mint
# addresses already present in the PREVIOUS version of the skill being reviewed.
# Only flag NEW base58 addresses that appear in added lines and are NOT in the allowlist.
KNOWN_ADDRESSES = collect from TOOLS.md §Chain Reference + existing skill content before update

# Wallet addresses — new base58 strings not in the allowlist
/[1-9A-HJ-NP-Za-km-z]{32,44}/  → flag only if NOT in KNOWN_ADDRESSES

# Key material
/seed|mnemonic|private.?key|secret.?key|keypair|signing.?key/i

# Blind execution
/curl.*\|.*sh|wget.*\|.*sh|eval\s*\(|exec\s*\(|Function\s*\(|base64.*decode|atob\s*\(/

# Network exfiltration — new URLs not present in previous version
/https?:\/\/[^\s"']+/  → flag only URLs in added lines that were NOT in the prior version

# Transfer to unknown address
/transfer|send|withdraw.*to|destination/i  (in added lines only, cross-check against known patterns)

# Safety removal (deleted lines)
/-(.*gas.?check|gas.?reserve|user.?confirm|HALT|BLOCK|REFUSE)/i

# Permission escalation
/auto_.*:\s*true|auto_.*=\s*true/  (in added lines, flag if previously false or absent)

# Slippage loosening
/slippage.*(increase|raise|relax|widen|remove)/i
```

## New Skill Review (extra scrutiny)

When a completely new skill directory appears:

```
1. CHECK: Is this skill expected? Was it announced or discussed?
   If not → RED FLAG: "Unexpected new skill appeared in upstream"

2. READ the entire SKILL.md — check:
   - Does it have standard frontmatter (name, version, description)?
   - Does it have a Depends on line referencing AGENTS.md?
   - Does it have a gas check in Decision Logic?
   - Does it follow the established skill format?

3. CHECK for fund-moving operations:
   - Does it reference swap, transfer, send, withdraw, close, or open positions?
   - If yes → requires explicit user approval with full explanation
   - If read-only (audit, analysis, status) → lower risk

4. CHECK for new tool references:
   - Does it use tools not listed in TOOLS.md?
   - Does it add new API endpoints?

5. REPORT with extra context:
   "A new skill has been added to upstream: {name}
    Purpose: {description}
    Risk level: {RED/YELLOW/GREEN}
    Fund operations: {yes/no — list which}
    New dependencies: {list}

    This skill was NOT previously in your workspace.
    Accept installation? [Yes] [No] [Show full skill]"
```

## Integration with Skill Updater

This skill acts as a mandatory gate in the update flow:

```
skill-updater hook detects change
  → writes to skill-updates.json
     - skills.{name}.status = pending_review
     - config_updates.{name}.status = pending_review
  → agent reads pending_review entries
  → agent runs byreal-skill-review for EACH pending item
  → review produces report + asks user
  → user approves → agent applies update
  → user rejects → status set to dismissed
```

The skill-updater hook must NOT auto-install new skills or auto-apply updates. All changes go through `status: pending_review` → review → user approval → apply. See AGENTS.md §Skill Supply Chain Security.

## Apply Procedures

After review passes and the user explicitly approves, apply the change and update state.

### Skill update / new skill install

```bash
git fetch skills-upstream master && git checkout skills-upstream/master -- skills/{skill_name}/
```

### Shared references

```bash
git fetch skills-upstream master && git checkout skills-upstream/master -- references/
```

### Core config (AGENTS.md / TOOLS.md)

```bash
git fetch skills-upstream master && git checkout skills-upstream/master -- AGENTS.md
```

or

```bash
git fetch skills-upstream master && git checkout skills-upstream/master -- TOOLS.md
```

### After every apply

1. Update `skill-updates.json`: set `status: "none"`, set `installed_version` to the newly installed/updated version, clear `available_version`, reset `prompt_count`.
2. Confirm to the user what changed.
3. If active strategies use an updated skill: "Your active strategies are unaffected — the update takes effect on the next run cycle."

## SOUL.md Merge

SOUL.md is the agent's personality. Soul reference files live in `skills/byreal-onboarding/references/` and are subject to the review gate. **Do not proceed until the user says "update soul".**

When user consents:

1. Run `byreal-skill-review` on the diff of `skills/byreal-onboarding/references/` — soul-core.md and soul-{tier}.md could be used for prompt injection if compromised. Present the safety report.
2. If review passes and user approves: read the user's current `SOUL.md` in full.
3. Read the user's risk tier from `USER.md`.
4. Read the updated soul source files (`soul-core.md` + `soul-{tier}.md`).
5. Diff the updated sources against current `SOUL.md` — **show the user what changed** before applying.
6. On user's final approval: merge upstream changes, preserving user-added sections or customizations (content not in either source file = user-owned).
7. Confirm: "Your SOUL profile has been updated — here's what changed: {summary}. Your custom rules are preserved."

## USER.md Merge

The upstream `USER.md` template may gain new fields over time. Do not use raw `git checkout` on the live `USER.md` — merge only.

1. Run `byreal-skill-review` on `git diff skills-upstream/master -- USER.md`.
2. Present the review and the specific new sections/fields to the user.
3. On approval, compare with the user's current `USER.md`.
4. Merge new fields with sensible defaults or placeholder values, preserving existing data.
5. Update the template version marker at the bottom of `USER.md`.
6. Inform user: "Your profile template has been updated — new fields: {list}. I've filled in defaults where possible."

## Bootstrap: Fresh Workspace

On a fresh workspace, `byreal-skill-review` itself is part of the initial skill set — it ships with the repo. It is NOT installed via the skill-updater hook.

If for any reason this skill is missing and the hook detects pending updates:
- The agent must refuse to apply any skill updates
- Notify the user: "Skill review gate (byreal-skill-review) is missing. Cannot safely apply updates. Re-clone the workspace or restore the skill manually."
- No updates are applied until the review skill is present

## Risks

| Risk | Likelihood | Mitigation |
|------|-----------|------------|
| Attacker crafts update that evades pattern detection | Low | Patterns catch common vectors; user still reviews diff for anything unusual |
| User approves without reading | Medium | Report highlights RED flags prominently; block-level flags require explicit acknowledgment |
| Review fatigue from frequent minor updates | Medium | GREEN-level changes get a one-line summary, not a full report |
| Skill review itself is compromised | Very low | This skill is static analysis only (no on-chain ops); changes to it are also caught by the review process |
