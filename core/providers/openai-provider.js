/**
 * Web Automation Toolkit — OpenAI Codex/GPT Provider
 * =====================================================
 * OpenAI provider with Codex OAuth token support.
 * Ported from vibeclaw_extension/core/providers/openai-provider.js.
 *
 * Supports: gpt-5.4, gpt-5.3-codex, gpt-5.2-codex, gpt-5.1-codex-max, gpt-4o
 * Auth: OAuth tokens or API key
 * Streaming: SSE via Responses API
 */

import { BaseProvider } from '../provider-base.js';
import { codexAuth } from './codex-auth.js';

const RESPONSES_URL = 'https://chatgpt.com/backend-api/codex/responses';

const AVAILABLE_MODELS = [
    { name: 'gpt-5.4', description: 'GPT-5.4 — latest, most capable' },
    { name: 'gpt-5.3-codex', description: 'GPT-5.3 Codex — latest coding' },
    { name: 'gpt-5.2-codex', description: 'GPT-5.2 Codex — strong coding' },
    { name: 'gpt-5.1-codex-max', description: 'GPT-5.1 Codex Max — maximum capability' },
    { name: 'gpt-5.1-codex', description: 'GPT-5.1 Codex — balanced' },
    { name: 'gpt-5.1-codex-mini', description: 'GPT-5.1 Codex Mini — fast' },
    { name: 'gpt-5-codex', description: 'GPT-5 Codex — stable' },
    { name: 'gpt-4o', description: 'GPT-4o — legacy, multimodal' },
];

const TEXT_EVENT_TYPES = new Set([
    'text', 'text.delta', 'text_delta', 'response.output_text.delta'
]);
const COMPLETION_EVENT_TYPES = new Set([
    'response.done', 'response.completed', 'completed'
]);

export class OpenAIProvider extends BaseProvider {
    constructor(config = {}) {
        super({
            name: 'openai',
            model: config.model || 'gpt-5.4',
            apiKey: config.apiKey || '',
            temperature: config.temperature ?? 0.7,
            maxTokens: config.maxTokens ?? 4096,
        });
    }

    async sendPrompt(prompt, options = {}) {
        await codexAuth.init();
        if (this.apiKey) codexAuth.setApiKey(this.apiKey);
        await codexAuth.ensureValidToken();

        let messageContent = prompt;
        if (options.imageDataUrl) {
            messageContent = [
                { type: 'input_text', text: prompt },
                { type: 'input_image', image_url: options.imageDataUrl }
            ];
        }

        const body = {
            model: this.model,
            input: [{ type: 'message', role: 'user', content: messageContent }],
            instructions: options.systemPrompt || 'You are an expert assistant integrated into Web Automation Toolkit. Be concise and action-oriented.',
            stream: true,
            store: false,
            include: ['reasoning.encrypted_content'],
        };

        if (this.model.includes('codex') || this.model.includes('5.')) {
            body.reasoning = { effort: options.reasoningEffort || 'medium' };
        }

        const headers = codexAuth.buildHeaders();
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 120000);
        if (options.abortSignal) {
            if (options.abortSignal.aborted) controller.abort();
            else options.abortSignal.addEventListener('abort', () => controller.abort(), { once: true });
        }

        try {
            const response = await fetch(RESPONSES_URL, {
                method: 'POST', headers,
                body: JSON.stringify(body), signal: controller.signal,
            });

            clearTimeout(timeoutId);

            if (!response.ok) {
                const errorText = await response.text().catch(() => '');
                if (response.status === 429) {
                    if (codexAuth.rotateAccount()) {
                        const retryHeaders = codexAuth.buildHeaders();
                        const retryResponse = await fetch(RESPONSES_URL, {
                            method: 'POST', headers: retryHeaders,
                            body: JSON.stringify(body), signal: controller.signal,
                        });
                        if (retryResponse.ok) {
                            return { text: await this._parseSSEStream(retryResponse, options.onChunk), model: this.model, metadata: { provider: 'openai', rotated: true } };
                        }
                    }
                    throw new Error(`OpenAI rate limit: ${errorText.slice(0, 100)}`);
                }
                if (response.status === 401 || response.status === 403) {
                    if (await codexAuth.handleAuthError()) {
                        const retryHeaders = codexAuth.buildHeaders();
                        const retryResponse = await fetch(RESPONSES_URL, {
                            method: 'POST', headers: retryHeaders,
                            body: JSON.stringify(body), signal: controller.signal,
                        });
                        if (retryResponse.ok) {
                            return { text: await this._parseSSEStream(retryResponse, options.onChunk), model: this.model, metadata: { provider: 'openai', refreshed: true } };
                        }
                    }
                    throw new Error(`OpenAI auth failed (${response.status}).`);
                }
                throw new Error(`OpenAI API error ${response.status}: ${errorText.slice(0, 200)}`);
            }

            const fullText = await this._parseSSEStream(response, options.onChunk);
            return { text: fullText, model: this.model, metadata: { provider: 'openai' } };
        } catch (e) {
            clearTimeout(timeoutId);
            if (e.name === 'AbortError') throw new Error('OpenAI request aborted');
            throw e;
        }
    }

    async _parseSSEStream(response, onChunk) {
        const text = await response.text();
        const chunks = [];
        for (const line of text.split('\n')) {
            if (!line || !line.startsWith('data: ')) continue;
            const dataStr = line.slice(6);
            if (dataStr === '[DONE]') break;
            try {
                const event = JSON.parse(dataStr);
                if (TEXT_EVENT_TYPES.has(event.type)) {
                    const delta = this._extractDelta(event);
                    if (delta) { chunks.push(delta); onChunk?.(delta); }
                } else if (COMPLETION_EVENT_TYPES.has(event.type)) break;
            } catch (e) { /* skip */ }
        }
        return chunks.join('');
    }

    _extractDelta(event) {
        for (const key of ['delta', 'content', 'text']) {
            if (typeof event[key] === 'string') return event[key];
        }
        if (typeof event.part === 'object' && event.part) return event.part.text || null;
        return null;
    }

    async isAvailable() {
        await codexAuth.init();
        if (this.apiKey) return true;
        return codexAuth.isAuthenticated;
    }

    getCapabilities() {
        return {
            provider: 'openai', model: this.model,
            supportsStreaming: true, supportsTools: true,
            supportsVision: this.model.includes('4o') || this.model.includes('5.'),
            maxTokens: this.maxTokens, contextWindow: 128000,
        };
    }

    getModels() { return AVAILABLE_MODELS; }

    async getStatus() {
        const available = await this.isAvailable().catch(() => false);
        const authInfo = codexAuth.getInfo();
        return {
            provider: 'openai', available, model: this.model,
            info: available
                ? `${authInfo.email || 'API Key'} (${authInfo.plan || 'unknown'})`
                : 'Not configured — need API key or OAuth login',
            auth: authInfo,
        };
    }
}
