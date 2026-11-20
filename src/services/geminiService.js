import { generateFromContents, generateStructured, getAIStatus, hasUsableProvider, testProviders, } from './ai/client';
export class AIClient {
    /** True when at least one provider has credentials / is local. */
    async isAvailable() {
        return hasUsableProvider();
    }
    async status() {
        return getAIStatus();
    }
    /**
     * One agentic turn. Streams when `onToken`/`onEvent` is supplied, otherwise
     * returns a single JSON result. Both paths produce the same shape.
     */
    async generate(contents, options = {}) {
        return generateFromContents(contents, options);
    }
    /** Multi-turn chat convenience wrapper. */
    async streamChat(messages, options, onToken) {
        const contents = messages
            .filter((m) => m.role !== 'assistant' || m.content.trim().length > 0)
            .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
        const result = await this.generate(contents, { ...options, onToken });
        return result.text;
    }
    /** JSON-schema constrained call (Build Doctor, FPS estimation). */
    async structured(contents, schema, options = {}) {
        return generateStructured(contents, schema, options);
    }
    /** Re-probe providers ("Test connection"). */
    async test() {
        return testProviders();
    }
}
export const aiClient = new AIClient();
/** Backwards-compatible alias: earlier phases imported `geminiClient`. */
export const geminiClient = aiClient;
/* -------------------------------------------------------------------------- */
/*  High-level entry points (used by the pages)                               */
/* -------------------------------------------------------------------------- */
export { generateBuild, refineBuild } from './buildAgent';
export { analyseBuildHealth, runBuildDoctor, suggestUpgrades } from './buildDoctor';
export { askAdvisor } from './advisorAgent';
export { estimateFpsWithAi } from './performanceAi';
