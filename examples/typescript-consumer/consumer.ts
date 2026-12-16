// Consumer-project check: imports every published export subpath.
// Run: npm run typecheck (pinned typescript 5.9.3 devDependency)
import * as m0 from "stellar-gatecheck";
import * as m1 from "stellar-gatecheck/provider";
import * as m2 from "stellar-gatecheck/repair";
import * as m3 from "stellar-gatecheck/claimable";
import * as m4 from "stellar-gatecheck/savings";
import * as m5 from "stellar-gatecheck/approval";
import * as m6 from "stellar-gatecheck/sdp";
import * as m7 from "stellar-gatecheck/tracking";
import * as m8 from "stellar-gatecheck/xdr";
import * as m9 from "stellar-gatecheck/intelligence";
import * as m10 from "stellar-gatecheck/asset";
import * as m11 from "stellar-gatecheck/issuer-verification";
import * as m12 from "stellar-gatecheck/failure-intelligence";
import * as m13 from "stellar-gatecheck/guardian";
import * as m14 from "stellar-gatecheck/repair-simulation";
import * as m15 from "stellar-gatecheck/rest";
import * as m16 from "stellar-gatecheck/batch-optimizer";
import * as m17 from "stellar-gatecheck/metrics";
import * as m18 from "stellar-gatecheck/csv";
import * as m19 from "stellar-gatecheck/benchmark-v2";
import * as m20 from "stellar-gatecheck/version";
import * as m21 from "stellar-gatecheck/concurrency";
import * as m22 from "stellar-gatecheck/nonce-store";
import * as m23 from "stellar-gatecheck/policy";
import * as m24 from "stellar-gatecheck/spending-reservations";
import * as m25 from "stellar-gatecheck/observability";
import * as m26 from "stellar-gatecheck/webhooks";
import * as m27 from "stellar-gatecheck/anomaly";
import * as m28 from "stellar-gatecheck/fee-advice";
import * as m29 from "stellar-gatecheck/signer-readiness";
import * as m30 from "stellar-gatecheck/ssrf";
import * as m31 from "stellar-gatecheck/redact";
import * as m32 from "stellar-gatecheck/sep41";
import * as m33 from "stellar-gatecheck/anchor";
import * as m34 from "stellar-gatecheck/path-quote";
import * as m35 from "stellar-gatecheck/sep7";
export const modules = [m0, m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11, m12, m13, m14, m15, m16, m17, m18, m19, m20, m21, m22, m23, m24, m25, m26, m27, m28, m29, m30, m31, m32, m33, m34, m35];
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
