# Pilot validation program — Stellar Pre-Flight

> **Status: program design, not results.** The targets below are goals for
> an ethical validation program. Nothing here claims they have been
> reached. Counts are only ever reported with dated, consented evidence
> (see "Reporting rules"); until then the honest count is the one in the
> public evidence, which today is **zero pilots** — validation so far is
> seeded testnet ground truth and mainnet read-only scans (`evidence.html`).

## Why

Pre-Flight's verdicts are proven against seeded testnet scenarios
(54/54 ground truth) and read-only mainnet data. What that does **not**
prove: that real disbursement operators hit these failures at a rate that
matters, that the repair workflow fits their operations, or that savings
figures match their costs. This program exists to test exactly that —
with consent, without hype, and with negative results reported too.

## Program targets (goals, not claims)

| Stage | Target | What counts |
|---|---|---|
| Discovery interviews | **10** | 30-min conversations with people who run Stellar disbursements/payouts (SDP operators, payroll, NGOs, gateways, wallet teams), using the interview guide below. |
| Developer evaluations | **5** | A developer integrates or runs Pre-Flight on their own data/code and returns the feedback form. |
| Pilot batches | **3** | A real (or realistic, consented) disbursement batch pre-flighted before send, with outcomes compared to chain results. |
| SDK integrations | **2** | Pre-Flight embedded in someone else's codebase (gateway, wallet, backend, CI gate), verified by their code/config, not by our say-so. |
| Documented pilot | **1** | One pilot written up publicly (with the pilot's written consent): setup, batch size, failures caught, repairs used, time/cost measured by the pilot, and what did **not** work. |

Targets are a funnel, not a quota to inflate: a stage counts only when its
evidence exists. Missing a target is reported as missing.

## Ethical workflow

1. **Recruit honestly.** Say what Pre-Flight is (pre-send checks + repair
   plans, no custody), what a pilot involves, and that negative feedback
   is wanted. No payment for positive statements; any compensation for
   interview time is disclosed in reporting.
2. **Consent before data.** No pilot data (CSVs, addresses, volumes,
   failure rates) is collected, stored, or quoted without explicit
   consent on the pilot form (`docs/templates/pilot-form.md`). Default:
   participants run Pre-Flight on their own machine and share only
   aggregates they choose.
3. **No keys, ever.** Pilots never share secret keys; Pre-Flight needs
   none. Anyone asking for keys in this program's name is an impostor.
4. **Testnet / read-only first.** First pilot batch runs on testnet or as
   a read-only shadow check beside the operator's existing process.
   Nothing in a pilot changes what gets signed or sent without the
   operator's own decision.
5. **Measure, don't simulate.** Savings are reported only from the
   pilot's measured failure rate, recovery time, and cost per failure —
   the simulation model (`src/savings.js`) is for planning, and its
   outputs are never quoted as pilot results.
6. **Report negatives.** Failures Pre-Flight missed, false alarms,
   workflow friction, and "not useful for us" outcomes are recorded and
   summarized alongside positives.
7. **Anonymity by default.** Participants are named only with written
   consent; otherwise reporting uses role + batch-size band only.
8. **Withdrawal.** A participant may withdraw consent at any time;
   their data is deleted and excluded from reporting.

## Interview guide (discovery)

- How do you disburse today (tool, batch size, frequency, assets)?
- What recipient failures have you actually hit (`op_no_trust`,
  `op_no_destination`, memo, capacity…)? How often, roughly?
- What does one failed payment cost you (time, support, re-issue)?
- How do you recover today? Who retries, how long does it take?
- Where would a pre-send check have to live to fit your flow
  (SDP, gateway, wallet, CI, CLI)?
- What would make you distrust or ignore a GO / WILL FAIL verdict?
- What evidence would you need before relying on this in production?

## Pilot batch protocol

1. Operator pre-flights the batch (shadow mode first) and records
   verdict counts + repair plans offered.
2. Operator sends through their normal process; chain outcomes recorded.
3. Compare: failures predicted vs occurred, failures missed, false
   alarms, repairs executed and their result, operator time spent.
4. Fill `docs/templates/pilot-feedback.md`; agree what may be published.

## Analytics: consent-only design (not installed)

**No tracking is installed in the web UI, CLI, SDK, or MCP server, and
none will be added without explicit opt-in consent.** If adoption
analytics are ever added, the design constraints are:

- **Opt-in only**, per installation, revocable; default off. No consent
  banner dark patterns; declining changes nothing functionally.
- **Anonymous aggregates only**: e.g. surface used (web/CLI/SDK/MCP),
  verdict-status counts, finding-code counts, batch-size band. Never
  addresses, amounts, assets+issuers of real payments, memos, IPs stored
  raw, or any identifier that can be tied to a person or payment.
- **No third-party trackers**, no fingerprinting, no cross-site anything.
- **Published schema + retention**: the exact event schema and retention
  period are documented in this file before any collection starts, and
  aggregate results are reported with their consent basis and sample size.
- Self-hosted / local-only counting (e.g. a local usage summary the user
  can inspect and choose to share) is preferred over any phone-home.

Until such a design is implemented and consented, adoption numbers come
only from this program's forms and public artifacts (issues, integrations
people choose to show) — stated with their source.

## Reporting rules

- Every public number names its stage, date range, and evidence type
  (interview notes, feedback form, pilot comparison, integration link).
- Program targets are always labelled as targets until met with evidence.
- Savings are quoted only as pilot-measured or as labelled simulation —
  never blended.
- The documented pilot (target: 1) is published only with the pilot's
  written consent, including its negative findings.

## Templates

- `docs/templates/pilot-form.md` — pilot intake + consent form.
- `docs/templates/pilot-feedback.md` — post-pilot / developer-evaluation
  feedback form.
- `docs/templates/interview-notes.md` — discovery interview notes.
- `docs/templates/issue-templates/` — GitHub issue-template examples
  (copy into `.github/ISSUE_TEMPLATE/` to activate; not active as shipped).
