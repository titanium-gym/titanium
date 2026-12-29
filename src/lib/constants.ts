export const PAGE_SIZE = 20;

/** Payments from this date on use the new fees. Use feeTiersFor() to pick the tiers. */
export const FEE_CHANGE_DATE = "2027-01-01";
/** Low and high fee, in the same order in both lists: convertFee() maps one to the other. */
export const FEE_TIERS_UNTIL_2026 = [30, 35] as const;
export const FEE_TIERS_FROM_2027 = [35, 40] as const;

/** Bono: no expiry (expires_at NULL). Counts as income, not as an active member. */
export const BONO_FEE = 20;

/** Every amount a member or payment can have; also in the SQL CHECKs (migration 006). */
export const FEE_AMOUNTS = [BONO_FEE, 30, 35, 40] as const;
export type FeeAmount = (typeof FEE_AMOUNTS)[number];

/** Old 10 € pass: may appear in photographed notes, but the app does not track it. */
export const IGNORED_IMPORT_FEE = 10;

export const EXPIRY_WARNING_DAYS = 3;

/** How often dashboard pages silently re-fetch server data (see AutoRefresh). */
export const AUTO_REFRESH_INTERVAL_MS = 60_000;
