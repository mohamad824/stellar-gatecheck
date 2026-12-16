# Pilot program — Stellar Pre-Flight

An open invitation to people who disburse or build payments on Stellar
to test Pre-Flight against their real workflow — and to tell us where
it does not fit.

> **Honest status: zero achieved.** As of this document, the program
> has **0 interviews, 0 developer evaluations, 0 pilot batches, 0 SDK
> integrations, and 0 documented pilots**. There are no customers,
> testimonials, partnerships, or adoption statistics to report,
> because none exist yet. Validation so far is seeded testnet ground
> truth and read-only mainnet measurement (see
> [../evidence.html](../evidence.html) and
> [quality-gates.md](quality-gates.md), where Adoption is rated
> **not ready**). Everything below is a target and an invitation, not
> a result.

The ethical rules, interview guide, and reporting rules live in
[pilot-validation.md](pilot-validation.md); this page is the public
program description: who it is for, what the targets are, and how to
join.

## Who should join

- **Disbursement operators** — SDP operators, payroll, NGOs, aid or
  grant programs, gateways — who send batches and have hit
  `op_no_trust`, `op_no_destination`, `op_line_full`, missing-memo
  (SEP-29), or look-alike-asset failures.
- **Wallet / backend developers** considering a pre-send check or a
  CI gate before signing.
- **AI-agent builders** whose agents propose Stellar payments and
  need a human-approval gate before any signing handoff (MCP surface).

You do not need to be large. A small, real batch with honest feedback
is worth more than a large hypothetical one.

## Targets (goals, not claims)

| Stage | Target | Achieved so far | What counts |
|---|---|---|---|
| Discovery interviews | 10 | **0** | 30-minute conversation using the guide in [pilot-validation.md](pilot-validation.md) |
| Developer evaluations | 5 | **0** | Developer runs/integrates Pre-Flight on their own data or code and returns the feedback form |
| Pilot batches | 3 | **0** | A real (or realistic, consented) batch pre-flighted before send, outcomes compared with chain results |
| SDK integrations | 2 | **0** | Pre-Flight embedded in someone else's codebase, verified by their code/config |
| Documented pilot | 1 | **0** | One pilot written up publicly with the pilot's written consent, including what did not work |

A stage counts only when its evidence exists (dated notes, a returned
form, a comparison, an integration link). Missing a target will be
reported as missing, not rounded up.

## Tracks — pick the smallest one that fits

1. **Interview (30 minutes).** How you disburse today, which failures
   you actually hit, what one failure costs, and where a pre-send
   check would have to live to fit your flow. No data leaves your
   machine; notes are anonymized unless you consent to be named.
2. **Developer evaluation (about an hour).** Clone the repo, follow
   [developer-quickstart.md](developer-quickstart.md), run it against
   your own test data, and return
   [templates/pilot-feedback.md](templates/pilot-feedback.md) —
   including "this would not work for us because…".
3. **Shadow pilot batch (one real batch, read-only).** Pre-flight a
   batch beside your existing process (testnet first, or mainnet
   read-only shadow). You send exactly as you normally would; we
   compare predicted failures, misses, false alarms, and repair plans
   against what the chain actually did. Nothing in a pilot changes
   what gets signed or sent without your own decision.
4. **Integration pilot.** Embed the SDK, CLI gate, or MCP server in
   your stack behind your own policy for `RISKY`/`ERROR`, with
   re-check immediately before signing. We help debug; you keep your
   keys, your signer, and your executor — Pre-Flight never holds
   keys, signs, or submits.

## How to join

1. Read the consent and data rules in
   [pilot-validation.md](pilot-validation.md) (consent before data,
   no keys ever, anonymity by default, withdrawal at any time).
2. Copy [templates/pilot-form.md](templates/pilot-form.md), fill in
   only what you are comfortable sharing (batch-size band is fine; do
   not attach real recipient data), and tick only the consent boxes
   you agree to — everything else defaults to no.
3. Send it via a GitHub issue on
   https://github.com/mohamad824/stellar-preflight with private
   details removed, or through a channel agreed with the maintainers
   first if your form contains anything sensitive. Issue templates
   ("Pilot request" and "Pilot feedback") are prepared in
   `.github/ISSUE_TEMPLATE/` (copies in `templates/issue-templates/`);
   they take effect on GitHub once pushed with the repo.
4. We reply with the smallest next step for your track and agree what
   may be recorded before anything runs.

**Never send secret keys or seed phrases.** A pilot never needs them;
anyone asking for them in this program's name is an impostor.

## What you get, what we ask

You get: a pre-flight report on your batch shape (verdict counts,
failures caught, repair plans), direct debugging help during the
pilot, and a write-up you review before anything is published.
We ask: the feedback form with measured numbers where you have them
(verdict counts, predicted vs actual failures, misses, false alarms,
operator time), and permission — only if you grant it — to quote you
anonymously or by name.

No payment is offered for positive statements. If interview time is
ever compensated, that is disclosed in reporting. Savings are quoted
only from a pilot's own measured failure rate and cost per failure;
the built-in simulation (`src/savings.js`) is a planning model and
its outputs are never presented as pilot results.

## Data, privacy, and analytics

- Default: you run Pre-Flight on your own machine and share only the
  aggregates you choose. No pilot data is collected, stored, or
  quoted without explicit consent on the form.
- **No tracking is installed** in the web UI, CLI, SDK, or MCP
  server, and none will be added without explicit opt-in consent
  (design constraints in [pilot-validation.md](pilot-validation.md)).
- Participants are named only with written consent; otherwise
  reporting uses role + batch-size band. Consent can be withdrawn at
  any time, and withdrawn data is deleted and excluded.

## How progress will be reported

- The table above is updated only with dated, consented evidence,
  naming the stage and evidence type for every count.
- Negative results — missed failures, false alarms, workflow
  friction, "not useful for us" — are summarized alongside positives.
- Until the first stage is met with evidence, the honest headline
  remains: **zero pilots, adoption not ready**. The first documented
  pilot, when one exists, will be linked from here and from the
  evidence page.

## Not a pilot

Downloading the repo, starring it, watching the demo video, or
running the seeded testnet validation does not count toward any
stage. Those are welcome — they are just not adoption evidence, and
this program will not present them as such.
