// Type declarations for ./policy (./src/policy.js).
// Generated from the runtime export surface; values are intentionally
// permissive (any) where the JS API is dynamically shaped — see docs/api.md
// for the documented contracts. Every runtime export is declared.

export declare const POLICY_REASON_CODES: any;
export declare const POLICY_SCHEMA: string;
export declare class PolicyDeniedError { constructor(...args: any[]); [key: string]: any; }
export declare function assertPolicyAllows(...args: any[]): any;
export declare function createAgentRiskPolicy(...args: any[]): any;
export declare function createPolicy(...args: any[]): any;
export declare function createPolicyAuditLog(...args: any[]): any;
export declare function evaluateAgentPolicy(...args: any[]): any;
export declare function evaluatePolicy(...args: any[]): any;
