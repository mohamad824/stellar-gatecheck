// Type declarations for ./sdp (./src/sdp.js).
// Generated from the runtime export surface; values are intentionally
// permissive (any) where the JS API is dynamically shaped — see docs/api.md
// for the documented contracts. Every runtime export is declared.

export declare const SDP_DEFAULT_POLICY: string;
export declare const SDP_MAX_VERDICT_AGE_SECONDS: number;
export declare function sha256HexSync(text: string): string;
export declare function sdpManifestHash(gate: any): string;
export declare const SDP_POLICIES: any;
export declare const SDP_WORKFLOW_STAGES: any;
export declare function parseSdpCsv(...args: any[]): any;
export declare function runSdpWorkflow(...args: any[]): any;
export declare function sdpGate(...args: any[]): any;
export declare function sdpManifestCsv(...args: any[]): any;
export declare function sdpMiddlewareDecision(...args: any[]): any;
export declare function sdpReconcile(...args: any[]): any;
export declare function sdpRowsToPayments(...args: any[]): any;
export declare function sdpWorkflowState(...args: any[]): any;
