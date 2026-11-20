import { DEFAULT_SOCKET_LONGEVITY, FORM_FACTOR_ROOM, REFERENCES, SCORE_WEIGHTS, SOCKET_LONGEVITY, USE_CASE_WEIGHTS, } from './reference.js';
const clamp = (n, min = 0, max = 100) => Math.min(max, Math.max(min, n));
const round = (n) => Math.round(n);
function num(value, fallback = 0) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
/* -------------------------------------------------------------------------- */
/*  Sub-scores                                                                */
/* -------------------------------------------------------------------------- */
export function performanceScore(items, useCase) {
    const weights = USE_CASE_WEIGHTS[useCase];
    let total = 0;
    for (const [category, weight] of Object.entries(weights)) {
        const component = items[category];
        if (!component)
            continue; // missing → contributes 0
        total += (component.performanceScore ?? 0) * weight;
    }
    return clamp(total);
}
export function compatibilityScore(report) {
    const score = 100 - report.errors.length * 25 - report.warnings.length * 8;
    return clamp(score);
}
export function valueScore(performance, totalPrice, currency = 'USD') {
    if (totalPrice <= 0 || performance <= 0)
        return 0;
    const perThousand = performance / (totalPrice / 1000);
    const benchmark = String(currency).toUpperCase() === 'EGP'
        ? REFERENCES.bestPerfPerThousandEgp
        : REFERENCES.bestPerfPerThousandDollars;
    return clamp((perThousand / benchmark) * 100);
}
export function efficiencyScore(performance, totalWatts) {
    if (performance <= 0)
        return 0;
    // A build that draws 0 W has nothing to judge (incomplete build).
    if (totalWatts <= 0)
        return 0;
    const wattsPerPoint = totalWatts / performance;
    if (wattsPerPoint <= 0)
        return 100;
    return clamp((REFERENCES.wattsPerPerfPoint / wattsPerPoint) * 100);
}
export function upgradabilityScore(items, totalWatts) {
    const socket = String(items.cpu?.specs.socket ?? '');
    const socketScore = SOCKET_LONGEVITY[socket.toUpperCase()] ?? DEFAULT_SOCKET_LONGEVITY;
    const psuWatts = num(items.psu?.specs.wattage, 0);
    const required = Math.max(1, totalWatts * 1.3);
    const headroom = psuWatts > 0 ? clamp((psuWatts / required) * 100) : 0;
    const ramSlots = num(items.motherboard?.specs.ramSlots, 0);
    const usedRamSlots = num(items.ram?.specs.sticks, 0);
    const freeRam = ramSlots > 0 ? clamp(((ramSlots - usedRamSlots) / ramSlots) * 100) : 0;
    // Case expansion: the largest form factor the case accepts, mapped to how
    // much room that leaves for future cards and drives.
    const supported = items.case?.specs.formFactorSupport;
    const caseRoom = Array.isArray(supported)
        ? Math.max(...supported.map((f) => FORM_FACTOR_ROOM[String(f).toUpperCase()] ?? 50), 0)
        : items.case
            ? 50
            : 0;
    return clamp(socketScore * 0.5 + headroom * 0.2 + freeRam * 0.15 + caseRoom * 0.15);
}
/* -------------------------------------------------------------------------- */
/*  Aggregate                                                                 */
/* -------------------------------------------------------------------------- */
export function calculateBuildScore(input) {
    const { items, compatibility, totalPrice, totalWatts, useCase } = input;
    const perf = round(performanceScore(items, useCase));
    const compat = round(compatibilityScore(compatibility));
    const selectedCurrency = Object.values(items ?? {}).find((item) => item?.currency)?.currency ?? 'USD';
    const value = round(valueScore(perf, totalPrice, selectedCurrency));
    const efficiency = round(efficiencyScore(perf, totalWatts));
    const upgradability = round(upgradabilityScore(items, totalWatts));
    const breakdown = {
        compatibility: compat,
        performance: perf,
        value,
        efficiency,
        upgradability,
    };
    const total = round(perf * SCORE_WEIGHTS.performance +
        compat * SCORE_WEIGHTS.compatibility +
        value * SCORE_WEIGHTS.value +
        efficiency * SCORE_WEIGHTS.efficiency +
        upgradability * SCORE_WEIGHTS.upgradability);
    return { total: clamp(total), breakdown, notes: explain(breakdown, input) };
}
function explain(breakdown, input) {
    const notes = [];
    const { items, budget, totalPrice } = input;
    if (breakdown.compatibility < 100)
        notes.push(`${input.compatibility.errors.length} compatibility error(s) cap the score.`);
    if (!items.gpu && input.useCase !== 'programming')
        notes.push('No GPU selected — performance is scored for CPU-only tasks.');
    const selectedCurrency = Object.values(items ?? {}).find((item) => item?.currency)?.currency ?? 'USD';
    if (breakdown.value < 50)
        notes.push(String(selectedCurrency).toUpperCase() === 'EGP'
            ? 'Performance per EGP is below the reference builds.'
            : 'Performance per dollar is below the reference builds.');
    if (breakdown.upgradability < 60)
        notes.push('Limited headroom for future upgrades (socket, PSU or slots).');
    if (budget && totalPrice > budget) {
        const currency = String(selectedCurrency).toUpperCase() === 'EGP' ? 'EGP ' : '$';
        notes.push(`Over budget by ${currency}${Math.round(totalPrice - budget)}.`);
    }
    return notes;
}
/** Compact "87 · strong value" label for cards. */
export function gradeBuild(total) {
    if (total >= 85)
        return { grade: 'A', label: 'Excellent' };
    if (total >= 70)
        return { grade: 'B', label: 'Solid' };
    if (total >= 55)
        return { grade: 'C', label: 'Workable' };
    return { grade: 'D', label: 'Needs work' };
}
/** Convenience wrapper when only the breakdown is needed. */
export function scoreToBreakdown(score) {
    return score.breakdown;
}
