import { calculateBuildTotals } from '@/lib/buildTotals';
import { isValidComponentPrice } from '@/lib/offerRanking';
import { evaluateCompatibility } from '@/lib/compatibility/engine';
import { USE_CASE_MAP } from '@/lib/constants';
import { ESSENTIAL_CATEGORIES } from '@/lib/compatibility/categories';
export const BUDGET_ALLOCATION = {
    gaming: {
        gpu: 0.42,
        cpu: 0.2,
        motherboard: 0.11,
        ram: 0.06,
        storage: 0.05,
        psu: 0.06,
        case: 0.07,
        cooling: 0.03,
    },
    ai: {
        gpu: 0.5,
        cpu: 0.15,
        motherboard: 0.08,
        ram: 0.09,
        storage: 0.06,
        psu: 0.05,
        case: 0.04,
        cooling: 0.03,
    },
    editing: {
        gpu: 0.32,
        cpu: 0.26,
        motherboard: 0.1,
        ram: 0.09,
        storage: 0.09,
        psu: 0.05,
        case: 0.05,
        cooling: 0.04,
    },
    programming: {
        gpu: 0.18,
        cpu: 0.3,
        motherboard: 0.12,
        ram: 0.12,
        storage: 0.12,
        psu: 0.06,
        case: 0.06,
        cooling: 0.04,
    },
    workstation: {
        gpu: 0.3,
        cpu: 0.28,
        motherboard: 0.1,
        ram: 0.11,
        storage: 0.09,
        psu: 0.05,
        case: 0.04,
        cooling: 0.03,
    },
    streaming: {
        gpu: 0.36,
        cpu: 0.25,
        motherboard: 0.1,
        ram: 0.08,
        storage: 0.07,
        psu: 0.06,
        case: 0.05,
        cooling: 0.03,
    },
};
const PICK_ORDER = [
    'cpu',
    'motherboard',
    'ram',
    'storage',
    'psu',
    'case',
    'gpu',
    'cooling',
];
/**
 * The only rules that matter while *selecting* parts. Kept local so the
 * fallback still works when the rule table cannot be fetched.
 * `compatibility_rules` remains the source of truth for the live builder.
 */
const PLATFORM_RULES = [
    {
        ruleKey: 'cpu_motherboard_socket',
        categoryA: 'cpu',
        categoryB: 'motherboard',
        ruleType: 'match',
        specPathA: 'socket',
        specPathB: 'socket',
        config: {},
        message: 'Socket mismatch',
        severity: 'error',
    },
    {
        ruleKey: 'cpu_ram_type',
        categoryA: 'cpu',
        categoryB: 'ram',
        ruleType: 'match',
        specPathA: 'ramType',
        specPathB: 'type',
        config: {},
        message: 'RAM type not supported by this CPU',
        severity: 'error',
    },
    {
        ruleKey: 'motherboard_ram_type',
        categoryA: 'motherboard',
        categoryB: 'ram',
        ruleType: 'match',
        specPathA: 'ramType',
        specPathB: 'type',
        config: {},
        message: 'RAM type mismatch',
        severity: 'error',
    },
    {
        ruleKey: 'cooling_socket_support',
        categoryA: 'cooling',
        categoryB: 'cpu',
        ruleType: 'match',
        specPathA: 'socketSupport',
        specPathB: 'socket',
        config: {},
        message: 'Cooler mounting unsupported',
        severity: 'error',
    },
];
/** Categories that must agree with each other to form a platform. */
const PLATFORM_CATEGORIES = ['cpu', 'motherboard', 'ram', 'cooling'];
const purchasable = (catalogue, category) => {
    const stockRank = { in_stock: 0, limited: 1, unknown: 2, out_of_stock: 3 };
    return catalogue
        .filter((c) => {
        return c.category === category && c.stockStatus !== 'out_of_stock' &&
            isValidComponentPrice(c);
    })
        .sort((a, b) => (stockRank[a.stockStatus] ?? stockRank.unknown) - (stockRank[b.stockStatus] ?? stockRank.unknown) || Number(a.priceIsStale === true) - Number(b.priceIsStale === true) || a.price - b.price);
};
/**
 * Does `candidate` fit the platform already in `items`?
 * Only rules whose opposite side is present are judged — a CPU cannot be
 * failed for a RAM type before any RAM has been chosen.
 */
function fitsPlatform(category, candidate, items) {
    const probe = { ...items, [category]: candidate };
    const rules = PLATFORM_RULES.filter((r) => (r.categoryA === category && probe[r.categoryB]) || (r.categoryB === category && probe[r.categoryA]));
    return rules.length === 0 || evaluateCompatibility(probe, rules).errors.length === 0;
}
/**
 * Cheapest complete, platform-consistent way to fill `categories` given `base`.
 * Returns `Infinity` when no consistent completion exists.
 */
function cheapestCompletion(categories, base, catalogue) {
    const probe = { ...base };
    let total = 0;
    for (const category of PICK_ORDER.filter((c) => categories.includes(c))) {
        if (probe[category])
            continue;
        const options = purchasable(catalogue, category);
        const candidate = PLATFORM_CATEGORIES.includes(category)
            ? options.find((option) => fitsPlatform(category, option, probe))
            : options[0];
        if (!candidate)
            return Number.POSITIVE_INFINITY;
        probe[category] = candidate;
        total += candidate.price;
    }
    return total;
}
/** Best value pick for a slot that still fits the platform and a price cap. */
function pickBest(category, catalogue, cap, items, preferences = []) {
    let options = purchasable(catalogue, category);
    const wantsAMD = preferences.includes('AMD CPU');
    const wantsIntelCore = preferences.includes('Intel CPU');
    if (category === 'cpu' && wantsAMD)
        options = options.filter((c) => /amd|ryzen/i.test(`${c.brand} ${c.name}`));
    if (category === 'cpu' && wantsIntelCore)
        options = options.filter((c) => /intel|core/i.test(`${c.brand} ${c.name}`) && !/pentium|celeron/i.test(c.name));
    const fitting = options.filter((c) => c.price <= cap);
    const byPerformance = (list) => [...list].sort((a, b) => Number(a.priceIsStale === true) - Number(b.priceIsStale === true) || (b.performanceScore ?? 0) - (a.performanceScore ?? 0) || a.price - b.price);
    // 1. Best compatible part within the cap.
    const compatibleFitting = byPerformance(fitting.filter((c) => fitsPlatform(category, c, items)));
    if (compatibleFitting[0])
        return compatibleFitting[0];
    // 2. Cheapest compatible part, even above the cap (the caller re-checks).
    const compatibleAny = options.filter((c) => fitsPlatform(category, c, items));
    if (compatibleAny[0])
        return compatibleAny[0];
    // 3. Nothing compatible exists — cheapest available, so the build is at least complete.
    return options[0] ?? null;
}
function reasonFor(component, useCase) {
    const perf = component.performanceScore ?? 0;
    switch (component.category) {
        case 'cpu':
            return `Best ${component.brand} CPU in budget for ${useCase}; ${perf}/100 performance score.`;
        case 'gpu':
            return `Highest-performing GPU that fits the ${useCase} allocation (${perf}/100).`;
        case 'motherboard':
            return `${component.specs?.chipset ?? 'Chipset'} board matching the CPU socket, with expansion headroom.`;
        case 'ram':
            return `${component.specs?.capacity ?? ''} GB ${component.specs?.type ?? ''} kit matching the platform's memory type.`;
        case 'storage':
            return `${component.specs?.capacity ?? ''} GB NVMe for fast boots and scratch space.`;
        case 'psu':
            return `${component.specs?.wattage ?? ''} W unit with headroom for transient spikes.`;
        case 'case':
            return 'Case with the airflow and GPU clearance this build needs.';
        case 'cooling':
            return "Cooler rated above the CPU's TDP to hold boost clocks.";
        default:
            return 'Balanced pick for this budget.';
    }
}
/**
 * Produce a complete build without any AI involvement.
 * Deterministic: the same catalogue + request always yields the same build.
 */
export function fallbackBuild(req, catalogue, degradedReason) {
    const allocation = BUDGET_ALLOCATION[req.useCase] ?? BUDGET_ALLOCATION.gaming;
    const requestedPreferences = [...(req.preferences ?? [])];
    if (/(?:amd|ryzen).{0,24}(?:cpu|processor)|(?:cpu|processor).{0,24}(?:amd|ryzen)/i.test(req.notes ?? ''))
        requestedPreferences.push('AMD CPU');
    if (/(?:intel|core i[3579]).{0,24}(?:cpu|processor)|(?:cpu|processor).{0,24}(?:intel|core i[3579])/i.test(req.notes ?? ''))
        requestedPreferences.push('Intel CPU');
    const items = {};
    const spent = () => calculateBuildTotals(items).totalPrice;
    const requestedCpu = (component) => {
        if (requestedPreferences.includes('AMD CPU'))
            return /amd|ryzen/i.test(`${component.brand} ${component.name}`);
        if (requestedPreferences.includes('Intel CPU'))
            return /intel|core/i.test(`${component.brand} ${component.name}`) && !/pentium|celeron/i.test(component.name);
        return true;
    };

    // First reserve the cheapest compatible completion of the required slots.
    // Optional GPU/cooling must never consume the money needed for a bootable PC.
    for (const category of ESSENTIAL_CATEGORIES) {
        const remaining = req.budget - spent();
        if (remaining <= 0)
            break;
        const upcoming = ESSENTIAL_CATEGORIES.slice(ESSENTIAL_CATEGORIES.indexOf(category) + 1);
        const reserve = cheapestCompletion(upcoming, items, catalogue);
        const cap = Number.isFinite(reserve) ? Math.max(0, remaining - reserve) : remaining;
        let options = purchasable(catalogue, category);
        if (category === 'cpu')
            options = options.filter(requestedCpu);
        const fitting = options.filter((option) => option.price <= cap && fitsPlatform(category, option, items));
        const ranked = [...fitting].sort((a, b) => Number(a.priceIsStale === true) - Number(b.priceIsStale === true) || (b.performanceScore ?? 0) - (a.performanceScore ?? 0) || a.price - b.price);
        const candidate = ranked[0] ?? options.find((option) => option.price <= remaining && fitsPlatform(category, option, items));
        if (candidate)
            items[category] = candidate;
    }

    // Best-effort completion for constrained budgets. Never exceed the requested
    // total, and preserve CPU/board/RAM compatibility when those parts exist.
    for (const category of ESSENTIAL_CATEGORIES) {
        if (items[category])
            continue;
        const remaining = req.budget - spent();
        if (remaining <= 0)
            break;
        let options = purchasable(catalogue, category).filter((option) => option.price <= remaining);
        if (category === 'cpu')
            options = options.filter(requestedCpu);
        const candidate = options.find((option) => fitsPlatform(category, option, items));
        if (candidate)
            items[category] = candidate;
    }

    // Add optional GPU/cooling only after every affordable essential part is reserved.
    for (const category of ['gpu', 'cooling']) {
        const remaining = req.budget - spent();
        if (remaining <= 0)
            break;
        const candidate = purchasable(catalogue, category)
            .filter((option) => option.price <= remaining && fitsPlatform(category, option, items))
            .sort((a, b) => Number(a.priceIsStale === true) - Number(b.priceIsStale === true) || (b.performanceScore ?? 0) - (a.performanceScore ?? 0) || a.price - b.price)[0];
        if (candidate)
            items[category] = candidate;
    }

    // Upgrade the selected parts with whatever remains, weighted by the chosen use case.
    const priority = Object.entries(allocation)
        .sort((a, b) => b[1] - a[1])
        .map(([category]) => category);
    for (const category of priority) {
        const current = items[category];
        if (!current)
            continue;
        const headroom = req.budget - spent() + current.price;
        const better = pickBest(category, catalogue, headroom, items, requestedPreferences);
        if (!better || better.id === current.id || better.price <= current.price)
            continue;
        if (spent() - current.price + better.price <= req.budget && fitsPlatform(category, better, items))
            items[category] = better;
    }
    const chosen = Object.values(items).filter((c) => Boolean(c));
    const useCaseLabel = USE_CASE_MAP[req.useCase]?.label ?? req.useCase;
    const missingCategories = ESSENTIAL_CATEGORIES.filter((category) => !items[category]);
    const totalPrice = calculateBuildTotals(chosen).totalPrice;
    const isComplete = missingCategories.length === 0;
    return {
        buildName: `${useCaseLabel} ${req.resolution ?? 'All-round'} Build`,
        items: chosen.map((component) => ({
            category: component.category,
            componentId: component.id,
            reason: reasonFor(component, useCaseLabel.toLowerCase()),
        })),
        components: chosen,
        totalPrice,
        totalWatts: Math.round(chosen.reduce((sum, component) => sum + (Number(component.powerDrawWatts) || 0), 0)),
        isComplete,
        missingCategories,
        explanation: isComplete
            ? `Rule-based selection for a ${useCaseLabel.toLowerCase()} system. Required parts were selected first, optional upgrades were added only when the budget allowed, and the total remains within budget.`
            : `The requested budget is not sufficient to complete every required part with the currently available catalogue. Missing: ${missingCategories.join(', ')}. The shown partial selection stays within budget.`,
        source: 'fallback',
        degradedReason,
    };
}
/** Notice shown in the UI when a fallback build was used. */
export function fallbackNotice(reason) {
    return reason
        ? `AI temporarily unavailable — showing a rule-based build (${reason}).`
        : 'AI temporarily unavailable — showing a rule-based build.';
}
