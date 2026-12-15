# SDP Middleware Prototype
Independent example adapter — not an official SDF plugin, not affiliated or
endorsed by SDF, no access to any production SDP instance.

SDP lifecycle: disbursement DRAFT → READY → STARTED (PAUSED/COMPLETED/
CANCELED); payment DRAFT → READY → PENDING → SUCCESS/FAILED/CANCELED, FAILED
retryable. CSV instructions upload only into DRAFT; approval roles separate
Initiator/Approver when `is_approval_required`. Webhooks are async outbox
events with no synchronous veto and no publicly documented event catalogue.
Therefore the gate is an operator-side wrapper: it withholds the
PATCH /disbursements/{id}/status (DRAFT→READY) call until policy passes.

Implemented (`src/sdp.js`): CSV import, pre-execution gate, problematic
recipient detection, batch aggregation via core, repair grouping, policies
(strict/balanced/warn_only) via `sdpMiddlewareDecision`, outcome
reconciliation + drift detection via `sdpReconcile`, operator manifest with
provenance. Attachment points: pre-upload gate; DRAFT-hold before READY;
approval evidence package for the Approver; re-check when registration
yields a walletAddress; repair-before-retry for FAILED payments; synchronous
wrapper before direct payments (which bypass workflow); webhook-triggered
reconciliation. SDP does not store Pre-Flight receipts or execute repair
XDR; that remains operator-side. Sources: developers.stellar.org SDP docs.
