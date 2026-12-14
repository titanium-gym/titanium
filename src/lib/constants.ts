export const PAGE_SIZE = 20;

export const FEE_TIERS = [30, 35] as const;
export type FeeTier = (typeof FEE_TIERS)[number];

/** 10 € pass: may appear in photographed notes, but the app does not track it. */
export const IGNORED_IMPORT_FEE = 10;

export const EXPIRY_WARNING_DAYS = 3;

/** How often dashboard pages silently re-fetch server data (see AutoRefresh). */
export const AUTO_REFRESH_INTERVAL_MS = 60_000;
