# OpenSSF Best Practices badge — ready-to-paste answers

Status: **not registered**. Registration at
https://www.bestpractices.dev needs the maintainer's own account, so
this file is the prepared checklist; the Scorecard
CII-Best-Practices check stays 0 until the badge is actually issued.
Answers below are for the "passing" level and match the repo as of
2026-12-17; re-verify each URL when submitting.

Project: Stellar Gatecheck — https://github.com/mohamad824/stellar-gatecheck
Description: Recipient-readiness checks before Stellar payments:
GO / RISKY / WILL FAIL verdicts with reasons, repair plans, unsigned
XDR per signer, batch manifest, MCP/REST/CLI/web surfaces.

| Criterion | Answer | Evidence |
|---|---|---|
| Basics: description, interaction, contribution | Met | README.md; CONTRIBUTING via README + issues |
| License | Met (MIT, OSI-approved) | LICENSE |
| Documentation: basics + interface | Met | README.md, docs/api.md, docs/mcp.md |
| Change control: public VCS, unique version numbering, release notes | Met | GitHub repo; semver tags v2.1.x; CHANGELOG.md + GitHub Releases |
| Reporting: bug process, vulnerability reporting | Met | GitHub Issues; SECURITY.md + private vulnerability reporting enabled |
| Quality: build system, automated test suite, new-functionality tests | Met | npm; 568 tests in CI on every PR; regression tests required by branch protection checks |
| Security: secure design, common weaknesses, crypto | Met | docs/threat-model.md; CodeQL security-extended 0 product alerts; no secret keys in product code, unsigned XDR only |
| Static analysis | Met | CodeQL workflow + OpenSSF Scorecard workflow |
| Dynamic analysis | Met | ClusterFuzzLite target fuzz/fuzz_parsers.js + scheduled mutation fuzzing (scripts/fuzz.mjs) |
| Dependency monitoring | Met | Dependabot (actions, npm, cargo) + npm audit workflow |

Maintainer steps (account required, ~10 minutes):
1. Sign in at https://www.bestpractices.dev with the GitHub account.
2. Add project with the repository URL above.
3. Paste the answers from this table; link the evidence files.
4. When the badge is issued, add it to README and re-run Scorecard;
   only then does CII-Best-Practices score above 0.
