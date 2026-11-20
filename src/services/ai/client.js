import { AIError } from '@/lib/aiError';
import { geminiProvider, setGeminiConfigured } from './providers/geminiProvider';
import { ProviderError } from './providers/errors';
import { toNeutralMessages, toNeutralRequest } from './translate';
import { probeModels, resolveModelSync } from './models';
import { discoverGeminiConfig } from './config';
import { getGroundingStatus, recordGroundedSearch } from './groundingBudget';
import { shouldGround } from './grounding';
import i18n from '@/i18n';
let lastModel = null;
let lastLatency = null;
let lastError = null;
/** Discover configuration, then report status. */
export async function getAIStatus() {
    const config = await discoverGeminiConfig();
    setGeminiConfigured(config.configured);
    return {
        provider: config.configured ? 'gemini' : null,
        providerName: config.configured ? geminiProvider.name : null,
        model: config.configured ? (lastModel ?? resolveModelSync('chat')) : null,
        latencyMs: lastLatency,
        configured: config.configured,
        fallbackConfigured: config.fallbackConfigured,
        error: lastError,
        diagnosis: config.configured ? null : config.diagnosis,
        grounding: getGroundingStatus(),
    };
}
export async function hasUsableProvider() {
    const config = await discoverGeminiConfig();
    setGeminiConfigured(config.configured);
    return config.configured;
}
/* -------------------------------------------------------------------------- */
/*  Request plumbing                                                          */
/* -------------------------------------------------------------------------- */
function toAIError(error) {
    if (error instanceof AIError)
        return error;
    if (error?.name === 'AbortError')
        return new AIError('aborted', 'Cancelled.');
    if (error instanceof ProviderError) {
        if (error.kind === 'rate_limit') {
            return new AIError('rate_limited', error.message || i18n.t('advisor.errors.quota'), error.status);
        }
        if (error.kind === 'auth') {
            if (error.status === 403) {
                return new AIError('unauthorized', i18n.t('advisor.errors.verifyEmail'), error.status);
            }
            if (/api key/i.test(error.message)) {
                return new AIError('not_configured', i18n.t('advisor.errors.notConfigured'), error.status);
            }
            return new AIError('unauthorized', i18n.t('advisor.errors.expired'), error.status);
        }
        if (error.kind === 'timeout' || error.status === 504) {
            return new AIError('upstream_timeout', i18n.t('advisor.errors.timeout'), error.status);
        }
        if (error.kind === 'invalid') {
            return new AIError('invalid_request', i18n.t('advisor.errors.invalidRequest'), error.status);
        }
        if (error.kind === 'server' && /configuration|migration|SUPABASE|GEMINI_API_KEY|usage protection/i.test(error.message)) {
            return new AIError('not_configured', i18n.t('advisor.errors.notConfigured'), error.status);
        }
        return new AIError('network', i18n.t('advisor.errors.network'), error.status);
    }
    return new AIError('network', i18n.t('advisor.errors.network'));
}
async function execute(operation, signal) {
    try {
        const started = performance.now();
        const result = await operation();
        lastLatency = Math.round(performance.now() - started);
        lastModel = geminiProvider.model();
        lastError = null;
        return result;
    }
    catch (error) {
        if (error?.name === 'AbortError' || signal?.aborted)
            throw new AIError('aborted', 'Cancelled.');
        // Model fallback is handled inside the provider before an error reaches
        // this layer. Retrying here used to clear the fallback cache and repeat the
        // same failed model, adding latency without improving availability.
        const message = error?.message ?? '';
        lastError = message;
        throw toAIError(error);
    }
}
/** Streaming chat. `grounded` is decided by the caller (or by `question`). */
export async function streamChat(messages, request, onToken, signal, onGrounding) {
    if (!request.grounded) {
        return execute(async () => {
            const result = await geminiProvider.streamChat({ ...request, messages }, onToken, signal, onGrounding);
            return {
                ...result,
                modelParts: result.modelParts ?? [],
                sources: result.sources ?? [],
                grounded: false,
                provider: 'gemini',
            };
        }, signal);
    }
    // Grounding is a scarce quota: refuse rather than burn a request that will 429.
    const budget = getGroundingStatus();
    if (budget.exhausted) {
        throw new AIError('rate_limited', 'The daily grounded-search budget is used up. Answers will be ungrounded until it resets.');
    }
    return execute(async () => {
        const result = await geminiProvider.streamChat({ ...request, messages }, onToken, signal, onGrounding);
        recordGroundedSearch();
        return {
            ...result,
            modelParts: result.modelParts ?? [],
            sources: result.sources ?? [],
            grounded: true,
            provider: 'gemini',
        };
    }, signal);
}
/** Non-streaming completion. */
export async function generateChat(messages, request, signal) {
    return execute(async () => {
        const result = await geminiProvider.generate({ ...request, messages }, signal);
        return {
            ...result,
            modelParts: result.modelParts ?? [],
            sources: result.sources ?? [],
            grounded: Boolean(request.grounded),
            provider: 'gemini',
        };
    }, signal);
}
/** Structured JSON output, validated by the caller. */
export async function generateStructured(contents, schema, options = {}) {
    const messages = toNeutralMessages(contents, options.systemInstruction);
    if (!messages.length)
        throw new AIError('invalid_request', 'Empty request.');
    const result = await execute(() => geminiProvider.generate({
        messages,
        model: options.model,
        jsonSchema: schema,
        temperature: options.temperature,
        thinkingLevel: options.thinkingLevel ?? 'LOW',
        maxTokens: options.maxOutputTokens ?? 4096,
    }, options.signal), options.signal);
    try {
        return JSON.parse(stripCodeFence(result.text));
    }
    catch {
        throw new AIError('upstream_error', 'The AI returned a response that was not valid JSON.');
    }
}
/** Models sometimes wrap JSON in a ```json fence despite instructions. */
export function stripCodeFence(text) {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
    return (fenced?.[1] ?? text).trim();
}
/* -------------------------------------------------------------------------- */
/*  Agent-facing adapter (agents still speak GeminiContent)                   */
/* -------------------------------------------------------------------------- */
/**
 * One agentic turn. When `onToken`/`onEvent` is present the response streams;
 * otherwise a single JSON result is returned. Both paths produce the same shape.
 *
 * `grounded` is inferred from the last user turn (see grounding.js) unless the
 * caller sets it explicitly.
 *
 * `modelParts` in the result is the model's turn exactly as Gemini produced it.
 * Agent loops MUST append it to the conversation as-is: rebuilding a model turn
 * from `toolCalls` drops `thoughtSignature` and the next request fails with
 * `400 Function call is missing a thought_signature in functionCall parts`.
 */
export async function generateFromContents(contents, options = {}) {
    const messages = toNeutralMessages(contents, options.systemInstruction);
    const request = toNeutralRequest(options);
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const decision = options.grounded ?? (lastUser ? shouldGround(lastUser.content).grounded : false);
    const grounded = decision && !request.tools?.length;
    if (options.onToken || options.onEvent) {
        const outcome = await streamChat(messages, { ...request, grounded }, (t) => options.onToken?.(t), options.signal);
        options.onEvent?.({
            type: 'done',
            text: outcome.text,
            toolCalls: outcome.toolCalls,
        });
        return {
            text: outcome.text,
            toolCalls: outcome.toolCalls,
            modelParts: outcome.modelParts,
            remaining: null,
            sources: outcome.sources,
        };
    }
    const outcome = await generateChat(messages, { ...request, grounded }, options.signal);
    return {
        text: outcome.text,
        toolCalls: outcome.toolCalls,
        modelParts: outcome.modelParts,
        remaining: null,
        sources: outcome.sources,
    };
}
/** Probe models and refresh status ("Test connection"). */
export async function testProviders() {
    const config = await discoverGeminiConfig(true);
    setGeminiConfigured(config.configured);
    if (!config.configured)
        return getAIStatus();
    let quotaMessage = null;
    const { modelId, attempts, rateLimited } = await probeModels('chat', async () => {
        // A 1-token request is enough to prove the model answers on this key.
        try {
            const res = await geminiProvider.generate({
                messages: [{ role: 'user', content: 'ping' }],
                maxTokens: 32,
            });
            return Boolean(res);
        }
        catch (error) {
            if (error instanceof ProviderError && error.kind === 'rate_limit') {
                quotaMessage = error.message;
                return 'rate_limited';
            }
            return false;
        }
    });
    lastModel = modelId;
    lastError = modelId
        ? null
        : rateLimited && quotaMessage
            ? quotaMessage
            : `No model answered. Tried: ${attempts.map((a) => `${a.model} (${a.ok ? 'ok' : 'fail'})`).join(', ')}`;
    return getAIStatus();
}
export { geminiProvider };
