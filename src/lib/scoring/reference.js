/**
 * Performance weights per use case.
 *
 * They must sum to 1.0 — asserted by the unit tests. A missing component
 * contributes 0 for its slice, which is what makes a half-built system score
 * low *and* makes the score jump when the missing part is added.
 */
export const USE_CASE_WEIGHTS = {
    gaming: { gpu: 0.55, cpu: 0.3, ram: 0.1, storage: 0.05 },
    ai: { gpu: 0.7, cpu: 0.15, ram: 0.15 },
    editing: { cpu: 0.4, gpu: 0.35, ram: 0.15, storage: 0.1 },
    programming: { cpu: 0.45, ram: 0.3, storage: 0.25 },
    workstation: { cpu: 0.4, ram: 0.3, gpu: 0.2, storage: 0.1 },
    streaming: { gpu: 0.45, cpu: 0.35, ram: 0.1, storage: 0.1 },
};
/** Top-level weighting of the five sub-scores. Sums to 1.0. */
export const SCORE_WEIGHTS = {
    performance: 0.3,
    compatibility: 0.25,
    value: 0.2,
    efficiency: 0.15,
    upgradability: 0.1,
};
/**
 * Currency-specific reference points for the value curve. USD test/legacy
 * builds retain the original benchmark; Egyptian retailer builds use a separate
 * EGP-per-thousand benchmark so currency changes do not collapse value scores.
 */
export const REFERENCES = {
    /** Highest total price among the seeded reference builds. */
    premiumPrice: 3249,
    /** Lowest "sweet spot" price. */
    budgetPrice: 1299,
    /**
     * Legacy USD performance-score per $1,000 benchmark (used by fixtures and
     * older imported builds).
     */
    bestPerfPerThousandDollars: 30,
    /** Approximate value benchmark for EGP-priced Egyptian retail builds. */
    bestPerfPerThousandEgp: 0.9,
    /** Typical watts-per-performance-point of the seeded builds (~6.2). */
    wattsPerPerfPoint: 6.2,
};
/** Socket longevity used by the upgradability sub-score (0–100). */
export const SOCKET_LONGEVITY = {
    AM5: 100,
    LGA1851: 80,
    LGA1700: 60,
    AM4: 30,
    LGA1200: 20,
};
export const DEFAULT_SOCKET_LONGEVITY = 50;
/**
 * Residual-slot capacity of a case form factor, used for the
 * "room to grow" part of upgradability.
 */
export const FORM_FACTOR_ROOM = {
    'E-ATX': 100,
    ATX: 85,
    mATX: 60,
    'Mini-ITX': 25,
    ITX: 25,
};
