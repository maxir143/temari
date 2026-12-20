/** Shared request and payload ceilings for the API, MCP and panel. */
export const LIMITS = {
  bodyBytes: 1_000_000,
  csvBodyBytes: 6_000_000,
  csvChars: 5_000_000,
  csvRows: 5000,
  metadataBytes: 16_384,
} as const;
