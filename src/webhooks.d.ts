// Type declarations for ./webhooks (./src/webhooks.js).
// Generated from the runtime export surface; values are intentionally
// permissive (any) where the JS API is dynamically shaped — see docs/api.md
// for the documented contracts. Every runtime export is declared.

export declare const WEBHOOK_EVENT_ID_HEADER: string;
export declare const WEBHOOK_EVENT_TYPE_HEADER: string;
export declare const WEBHOOK_MAX_TOLERANCE_SECONDS: number;
export declare const WEBHOOK_SCHEMA: string;
export declare const WEBHOOK_SIGNATURE_HEADER: string;
export declare const WEBHOOK_TIMESTAMP_HEADER: string;
export declare function createWebhookSender(...args: any[]): any;
export declare function isPublicIp(...args: any[]): any;
export declare function signWebhookPayload(...args: any[]): any;
export declare function validateWebhookUrl(...args: any[]): any;
export declare function verifyWebhookSignature(...args: any[]): any;
export declare function webhookSenderFromEnv(...args: any[]): any;
