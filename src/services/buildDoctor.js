import { evaluateCompatibility } from '@/lib/compatibility/engine';
import { calculateBuildScore } from '@/lib/scoring/buildScore';
import { geminiClient } from './geminiService';
import { getCompatibilityRules } from './componentsService';
import { DOCTOR_RESPONSE_SCHEMA, doctorSystemInstruction, doctorUserPrompt, } from './prompts/buildDoctor';
import { calculateBuildTotals } from '@/lib/buildTotals';
import { isValidComponentPrice } from '@/lib/offerRanking';
/** Deterministic health snapshot used by the builder panel and the doctor. */
export function analyseBuildHealth(build) {
    const components = Object.values(build.items).filter((c) => Boolean(c));
    const totals = calculateBuildTotals(components, build.quantities ?? {});
    const priceComplete = totals.priceComplete;
    const totalPrice = priceComplete ? totals.totalPrice : null;
    const totalWatts = totals.totalWatts;
    const compatibility = evaluateCompatibility(build.items, build.rules);
    const score = calculateBuildScore({
        items: build.items,
        compatibility,
        totalPrice: priceComplete ? totalPrice : 0,
        totalWatts,
        useCase: build.useCase,
    });
    return {
        score,
        compatibility,
        totalPrice,
        totalWatts,
        priceComplete,
        invalidPriceCount: totals.invalidPriceCount,
        mixedCurrencies: totals.mixedCurrencies,
    };
}
/**
 * Try every catalogue part in every category and keep the ones that raise the
 * score. Deterministic and exhaustive over a 32-part catalogue, so it is cheap.
 */
export function findUpgrades(options) {
    const { items, useCase, rules, catalogue, budget, quantities = {}, limit = 3 } = options;
    const base = analyseBuildHealth({ items, useCase, rules, quantities });
    // Price deltas and value scores are meaningless when any selected part lacks
    // a trustworthy EGP quote, so wait until the base build is price-complete.
    if (!base.priceComplete)
        return [];
    const candidates = [];
    for (const replacement of catalogue) {
        const current = items[replacement.category];
        if (current?.id === replacement.id)
            continue;
        if (replacement.stockStatus === 'out_of_stock')
            continue;
        const nextItems = { ...items, [replacement.category]: replacement };
        const nextTotals = calculateBuildTotals(nextItems, quantities);
        if (!nextTotals.priceComplete)
            continue;
        const nextPrice = nextTotals.totalPrice;
        const priceDelta = nextPrice - base.totalPrice;
        if (budget !== undefined && nextPrice > budget)
            continue;
        const next = analyseBuildHealth({ items: nextItems, useCase, rules, quantities });
        const scoreDelta = next.score.total - base.score.total;
        if (scoreDelta <= 0)
            continue;
        candidates.push({
            category: replacement.category,
            fromComponentId: current?.id ?? null,
            toComponentId: replacement.id,
            component: replacement,
            scoreDelta,
            priceDelta,
            efficiency: priceDelta <= 0 ? Number.POSITIVE_INFINITY : scoreDelta / priceDelta,
        });
    }
    candidates.sort((a, b) => b.efficiency - a.efficiency || b.scoreDelta - a.scoreDelta);
    // At most one suggestion per category, otherwise three GPU swaps look silly.
    const perCategory = new Set();
    const picked = [];
    for (const candidate of candidates) {
        if (perCategory.has(candidate.category))
            continue;
        perCategory.add(candidate.category);
        picked.push(candidate);
        if (picked.length >= limit)
            break;
    }
    return picked;
}
/* -------------------------------------------------------------------------- */
/*  Doctor (AI-interpreted)                                                   */
/* -------------------------------------------------------------------------- */
export async function runBuildDoctor(build, catalogue, options = {}) {
    const health = analyseBuildHealth(build);
    const upgrades = findUpgrades({
        items: build.items,
        useCase: build.useCase,
        rules: build.rules,
        catalogue,
        budget: build.budget,
        quantities: build.quantities ?? {},
    });
    const input = {
        buildName: build.name,
        useCase: build.useCase,
        priceComplete: health.priceComplete,
        invalidPriceCount: health.invalidPriceCount,
        totalPrice: health.totalPrice,
        totalWatts: health.totalWatts,
        budget: build.budget,
        score: {
            total: health.priceComplete ? health.score.total : null,
            breakdown: {
                ...health.score.breakdown,
                value: health.priceComplete ? health.score.breakdown.value : null,
            },
        },
        compatibility: {
            errors: health.compatibility.errors.map((e) => e.message),
            warnings: health.compatibility.warnings
                .filter((w) => !w.ruleKey.startsWith('missing_'))
                .map((w) => w.message),
        },
        parts: Object.values(build.items)
            .filter((c) => Boolean(c))
            .map((c) => ({
            id: c.id,
            category: c.category,
            name: c.name,
            quantity: build.quantities?.[c.category] ?? 1,
            price: isValidComponentPrice(c) ? c.price : null,
            perf: c.performanceScore,
        })),
        candidates: upgrades.map((u) => ({
            id: u.toComponentId,
            category: u.category,
            name: u.component.name,
            price: u.component.price,
            perf: u.component.performanceScore,
        })),
    };
    try {
        const report = await geminiClient.structured([{ role: 'user', parts: [{ text: doctorUserPrompt(input) }] }], DOCTOR_RESPONSE_SCHEMA, {
            model: 'quality',
            systemInstruction: doctorSystemInstruction(),
            temperature: 0.4,
            signal: options.signal,
        });
        const safeReport = sanitiseReport(report, upgrades);
        if (!health.priceComplete)
            safeReport.verdict = 'needs_work';
        return safeReport;
    }
    catch {
        return localReport(build, health, upgrades);
    }
}
/** Drop upgrade rows whose IDs the model invented, and clamp deltas. */
function sanitiseReport(report, allowed) {
    const allowedIds = new Map(allowed.map((u) => [u.toComponentId, u]));
    const upgrades = (report.upgrades ?? [])
        .filter((u) => allowedIds.has(u.toComponentId))
        .map((u) => ({
        category: u.category,
        fromComponentId: u.fromComponentId ?? allowedIds.get(u.toComponentId)?.fromComponentId ?? null,
        toComponentId: u.toComponentId,
        expectedScoreDelta: allowedIds.get(u.toComponentId)?.scoreDelta ?? 0,
        reason: u.reason,
    }));
    return {
        summary: report.summary || 'Review complete.',
        strengths: (report.strengths ?? []).slice(0, 5),
        weaknesses: (report.weaknesses ?? []).slice(0, 5),
        verdict: report.verdict ?? 'good',
        upgrades,
    };
}
/** Deterministic report when Gemini is unavailable. */
function localReport(build, health, upgrades) {
    const { breakdown } = health.score;
    const weaknesses = [];
    const strengths = [];
    if (health.compatibility.errors.length)
        weaknesses.push(...health.compatibility.errors.map((e) => e.message));
    if (!health.priceComplete)
        weaknesses.push(`${health.invalidPriceCount} selected part price(s) are unavailable or not valid EGP quotes; the total and value score are withheld.`);
    else if (breakdown.value < 60)
        weaknesses.push('Performance per EGP is below the reference builds.');
    if (breakdown.efficiency < 60)
        weaknesses.push('The build draws more power than its performance justifies.');
    if (breakdown.upgradability < 60)
        weaknesses.push('Limited upgrade headroom (socket, PSU or slots).');
    if (health.totalWatts > 0 && !build.items.psu)
        weaknesses.push('No PSU selected.');
    if (breakdown.performance >= 80)
        strengths.push('Strong component performance for this workload.');
    if (breakdown.compatibility === 100)
        strengths.push('No compatibility conflicts.');
    if (health.priceComplete && breakdown.value >= 70)
        strengths.push('Good value for the money.');
    const verdict = !health.priceComplete
        ? 'needs_work'
        : health.score.total >= 85 && health.compatibility.errors.length === 0
            ? 'excellent'
            : health.score.total >= 70
                ? 'good'
                : health.score.total >= 50
                    ? 'needs_work'
                    : 'rebuild';
    return {
        summary: `${health.priceComplete ? `Scored ${health.score.total}/100` : 'Financial score unavailable until every selected part has a valid EGP price'} with ${health.compatibility.errors.length} error(s) and ${health.compatibility.warnings.length} warning(s). This report was produced by the deterministic analyser (the AI reviewer was unavailable).`,
        strengths: strengths.length ? strengths : ['Components are internally consistent.'],
        weaknesses: weaknesses.length ? weaknesses : ['No major weaknesses found.'],
        verdict,
        upgrades: upgrades.map((u) => ({
            category: u.category,
            fromComponentId: u.fromComponentId,
            toComponentId: u.toComponentId,
            expectedScoreDelta: u.scoreDelta,
            reason: `Swap to ${u.component.name} for +${u.scoreDelta} points${u.priceDelta >= 0 ? ` (+EGP ${Math.round(u.priceDelta).toLocaleString('en-EG')})` : ` (-EGP ${Math.round(Math.abs(u.priceDelta)).toLocaleString('en-EG')})`}.`,
        })),
    };
}
/** Deterministic-only upgrade list (no AI), used by the dashboard cards. */
export async function suggestUpgrades(items, useCase, catalogue, budget) {
    const rules = await loadRules();
    return findUpgrades({ items, useCase, rules, catalogue, budget });
}
async function loadRules() {
    try {
        // getCompatibilityRules normalises Supabase snake_case rows into the
        // domain model already. Do not map it a second time: CompatibilityRule
        // deliberately exposes ruleKey/categoryA/ruleType/specPathA/specPathB.
        return await getCompatibilityRules();
    }
    catch (error) {
        console.warn('[Build Doctor] Could not load compatibility rules:', error);
        return [];
    }
}
