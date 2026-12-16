// Single source of truth for the package version (v0.9.2).
// package.json / package-lock.json must match; test/v081-consistency
// enforces it. REST /health, MCP serverInfo and CLI --version read this.
export const VERSION = "0.9.2";
