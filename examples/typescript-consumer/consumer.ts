// Consumer-project check: imports every published export subpath.
// Run: npm run typecheck (pinned typescript 5.9.3 devDependency)
import * as m0 from "@mohamad824/stellar-gatecheck";
import * as m1 from "@mohamad824/stellar-gatecheck/provider";
import * as m2 from "@mohamad824/stellar-gatecheck/repair";
import * as m3 from "@mohamad824/stellar-gatecheck/claimable";
import * as m4 from "@mohamad824/stellar-gatecheck/savings";
import * as m5 from "@mohamad824/stellar-gatecheck/approval";
import * as m6 from "@mohamad824/stellar-gatecheck/sdp";
import * as m7 from "@mohamad824/stellar-gatecheck/tracking";
import * as m8 from "@mohamad824/stellar-gatecheck/xdr";
import * as m9 from "@mohamad824/stellar-gatecheck/intelligence";
import * as m10 from "@mohamad824/stellar-gatecheck/asset";
import * as m11 from "@mohamad824/stellar-gatecheck/issuer-verification";
import * as m12 from "@mohamad824/stellar-gatecheck/failure-intelligence";
import * as m13 from "@mohamad824/stellar-gatecheck/guardian";
import * as m14 from "@mohamad824/stellar-gatecheck/repair-simulation";
import * as m15 from "@mohamad824/stellar-gatecheck/rest";
import * as m16 from "@mohamad824/stellar-gatecheck/batch-optimizer";
import * as m17 from "@mohamad824/stellar-gatecheck/metrics";
import * as m18 from "@mohamad824/stellar-gatecheck/csv";
import * as m19 from "@mohamad824/stellar-gatecheck/benchmark-v2";
import * as m20 from "@mohamad824/stellar-gatecheck/version";
import * as m21 from "@mohamad824/stellar-gatecheck/concurrency";
import * as m22 from "@mohamad824/stellar-gatecheck/nonce-store";
import * as m23 from "@mohamad824/stellar-gatecheck/policy";
import * as m24 from "@mohamad824/stellar-gatecheck/spending-reservations";
import * as m25 from "@mohamad824/stellar-gatecheck/observability";
import * as m26 from "@mohamad824/stellar-gatecheck/webhooks";
import * as m27 from "@mohamad824/stellar-gatecheck/anomaly";
import * as m28 from "@mohamad824/stellar-gatecheck/fee-advice";
import * as m29 from "@mohamad824/stellar-gatecheck/signer-readiness";
import * as m30 from "@mohamad824/stellar-gatecheck/ssrf";
import * as m31 from "@mohamad824/stellar-gatecheck/redact";
import * as m32 from "@mohamad824/stellar-gatecheck/sep41";
import * as m33 from "@mohamad824/stellar-gatecheck/anchor";
import * as m34 from "@mohamad824/stellar-gatecheck/path-quote";
export const modules = [m0, m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11, m12, m13, m14, m15, m16, m17, m18, m19, m20, m21, m22, m23, m24, m25, m26, m27, m28, m29, m30, m31, m32, m33, m34];
// Provenance failover/notFoundReads are typed (not any): a consumer
// can read them without narrowing.
export function provenanceNotes(v: m0.Verdict): string[] {
  const notes: string[] = [];
  const failover = v.provenance?.failover;
  if (failover) notes.push(
    `failover lastServed=${failover.lastServed?.kind ?? "none"} ` +
    `servedDuringVerdict=${failover.servedDuringVerdict.length}`);
  for (const read of v.provenance?.notFoundReads ?? [])
    notes.push(`404 ${read.role} cached=${read.cached}`);
  return notes;
}
