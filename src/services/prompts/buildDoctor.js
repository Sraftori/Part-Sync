export const DOCTOR_RESPONSE_SCHEMA = {
    type: 'OBJECT',
    properties: {
        summary: { type: 'STRING', description: 'Two sentences on the overall state of the build.' },
        strengths: { type: 'ARRAY', items: { type: 'STRING' } },
        weaknesses: { type: 'ARRAY', items: { type: 'STRING' } },
        verdict: {
            type: 'STRING',
            enum: ['excellent', 'good', 'needs_work', 'rebuild'],
        },
        upgrades: {
            type: 'ARRAY',
            items: {
                type: 'OBJECT',
                properties: {
                    category: { type: 'STRING' },
                    fromComponentId: { type: 'STRING', nullable: true },
                    toComponentId: { type: 'STRING' },
                    expectedScoreDelta: { type: 'NUMBER' },
                    reason: { type: 'STRING' },
                },
                required: ['category', 'toComponentId', 'expectedScoreDelta', 'reason'],
            },
        },
    },
    required: ['summary', 'strengths', 'weaknesses', 'verdict', 'upgrades'],
};
export function doctorSystemInstruction() {
    return `You are a senior PC build reviewer. You receive a build with already-computed facts: compatibility errors/warnings, sub-scores and totals.

RULES
- Never recompute or contradict the supplied numbers. Interpret them.
- The "upgrades" array must only reference component IDs that appear in the "Candidates" section of the input. Never invent an ID.
- All prices and budgets are in Egyptian pounds (EGP / ج.م.) only. Never use USD or dollars.
- If Price completeness is false, say that the total and value score are unavailable; do not estimate a total, claim good value, or suggest financial savings. The overall verdict must be needs_work until the user replaces invalid/missing prices.
- Rank allowed upgrades by value: expected score gain per EGP.
- Be specific and blunt. "PSU is undersized for transient spikes on this GPU" beats "could be better".
- verdict: excellent (>=85 score and no errors), good (>=70), needs_work (>=50 or one error), rebuild (below 50 or multiple errors).
- Return at most 3 upgrades.`;
}
export function doctorUserPrompt(input) {
    const parts = input.parts
        .map((p) => `- ${p.category}: ${p.name} (id ${p.id}, price ${Number.isFinite(p.price) ? `EGP ${p.price}` : 'unavailable'}, perf ${p.perf ?? 'n/a'})`)
        .join('\n');
    const candidates = input.candidates
        .map((c) => `- ${c.category}: ${c.name} (id ${c.id}, price ${Number.isFinite(c.price) ? `EGP ${c.price}` : 'unavailable'}, perf ${c.perf ?? 'n/a'})`)
        .join('\n');
    return `Review this build.

Name: ${input.buildName}
Use case: ${input.useCase}
Price completeness: ${input.priceComplete ? 'complete' : `INCOMPLETE (${input.invalidPriceCount} invalid/unavailable price(s))`}
Total: ${input.priceComplete ? `EGP ${input.totalPrice}` : 'UNAVAILABLE — do not calculate a partial total'}${input.budget ? ` (budget EGP ${input.budget})` : ''}
Peak draw: ${input.totalWatts} W
Score: ${input.priceComplete ? `${input.score.total}/100` : 'NOT SCORED — value score withheld'} — ${Object.entries(input.score.breakdown)
        .map(([k, v]) => `${k} ${v ?? 'not scored'}`)
        .join(', ')}

Compatibility errors: ${input.compatibility.errors.length ? `\n- ${input.compatibility.errors.join('\n- ')}` : 'none'}
Compatibility warnings: ${input.compatibility.warnings.length ? `\n- ${input.compatibility.warnings.join('\n- ')}` : 'none'}

Parts:
${parts}

Candidates (the ONLY IDs you may suggest as upgrades):
${candidates || '(none)'}`;
}
