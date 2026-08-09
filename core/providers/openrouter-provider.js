/**
 * Web Automation Toolkit — OpenRouter Provider
 * ================================================
 * Multi-model provider via OpenRouter API.
 * Ported from vibeclaw_extension/core/providers/openrouter-provider.js.
 *
 * Supports:
 *   - Free models (no API key): gemma-3-27b, llama-3.1-8b, deepseek-r1
 *   - Pro models (API key required): claude-opus, gpt-5, gemini-3-pro
 *   - Fallback chain for free models
 *   - SSE streaming
 */

import { BaseProvider } from '../provider-base.js';

const FREE_MODELS = [
    { name: 'google/gemma-3-27b-it:free', description: 'Gemma 3 27B — free' },
    { name: 'meta-llama/llama-3.1-8b-instruct:free', description: 'Llama 3.1 8B — free' },
    { name: 'deepseek/deepseek-r1:free', description: 'DeepSeek R1 — free' },
    { name: 'microsoft/phi-4:free', description: 'Phi-4 — free' },
    { name: 'mistralai/mistral-small-3.1-24b-instruct:free', description: 'Mistral Small 3.1 — free' },
];

const PRO_MODELS = [
    { name: 'anthropic/claude-sonnet-4', description: 'Claude Sonnet 4' },
    { name: 'anthropic/claude-opus-4', description: 'Claude Opus 4' },
    { name: 'openai/gpt-5', description: 'GPT-5' },
    { name: 'openai/o3', description: 'O3 reasoning' },
    { name: 'google/gemini-2.5-pro', description: 'Gemini 2.5 Pro' },
    { name: 'google/gemini-2.5-flash', description: 'Gemini 2.5 Flash' },
    { name: 'deepseek/deepseek-r1', description: 'DeepSeek R1' },
    { name: 'qwen/qwen3-235b-a22b', description: 'Qwen3 235B' },
];

const TRANSIENT_ERRORS = [429, 500, 502, 503];
const MAX_RETRIES = 3;
const OPENROUTER_API = 'https://openrouter.ai/api/v1/chat/completions';

export class OpenRouterProvider extends BaseProvider {
    constructor(config = {}) {
        super({
            name: 'openrouter',
            model: config.model || 'google/gemma-3-27b-it:free',
            apiKey: config.apiKey || '',
            temperature: config.temperature ?? 0.7,
            maxTokens: config.maxTokens ?? 4096,
        });
    }

    async sendPrompt(prompt, options = {}) {
        const { onChunk, abortSignal, systemPrompt } = options;
        const messages = [];
        if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
        if (typeof prompt === 'string') messages.push({ role: 'user', content: prompt });
        else if (Array.isArray(prompt)) messages.push(...prompt);

        const isFreeModel = this.model.endsWith(':free');
        const useStream = !!onChunk;

        if (isFreeModel && !this.apiKey) {
            return this._sendWithFallback(messages, options);
        }
        return this._doRequest(this.model, messages, useStream, onChunk, abortSignal);
    }

    async _sendWithFallback(messages, options) {
        const { onChunk, abortSignal } = options;
        const useStream = !!onChunk;
        const models = FREE_MODELS.map(m => m.name);
        const ordered = [this.model, ...models.filter(m => m !== this.model)];

        for (const model of ordered) {
            try {
                console.log(`[OpenRouter] Trying ${model}...`);
                return await this._doRequest(model, messages, useStream, onChunk, abortSignal);
            } catch (err) {
                if (err.status && TRANSIENT_ERRORS.includes(err.status)) continue;
                throw err;
            }
        }
        throw new Error('All free models exhausted. Please provide an API key for pro models.');
    }

    async _doRequest(model, messages, stream, onChunk, abortSignal) {
        const headers = { 'Content-Type': 'application/json' };
        if (this.apiKey) headers['Authorization'] = `Bearer ${this.apiKey}`;
        headers['HTTP-Referer'] = 'https://web-automation-toolkit.dev';
        headers['X-Title'] = 'Web Automation Toolkit';

        const body = {
            model, messages,
            temperature: this.temperature,
            max_tokens: this.maxTokens,
            stream,
        };

        let lastError = null;
        for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
            try {
                const response = await fetch(OPENROUTER_API, {
                    method: 'POST', headers,
                    body: JSON.stringify(body), signal: abortSignal,
                });

                if (!response.ok) {
                    const errBody = await response.text().catch(() => '');
                    const err = new Error(`OpenRouter ${response.status}: ${errBody}`);
                    err.status = response.status;
                    if (TRANSIENT_ERRORS.includes(response.status) && attempt < MAX_RETRIES - 1) {
                        await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
                        lastError = err;
                        continue;
                    }
                    throw err;
                }

                if (stream) {
                    return this._handleStream(response, onChunk);
                } else {
                    const data = await response.json();
                    const text = data.choices?.[0]?.message?.content || '';
                    return {
                        text, model: data.model || model,
                        metadata: { id: data.id, usage: data.usage },
                        usage: data.usage ? {
                            promptTokens: data.usage.prompt_tokens || 0,
                            completionTokens: data.usage.completion_tokens || 0,
                            totalTokens: data.usage.total_tokens || 0,
                        } : undefined,
                    };
                }
            } catch (err) {
                if (err.name === 'AbortError') throw err;
                lastError = err;
                if (attempt < MAX_RETRIES - 1 && !err.status) {
                    await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
                    continue;
                }
            }
        }
        throw lastError || new Error('OpenRouter request failed');
    }

    async _handleStream(response, onChunk) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let fullText = '';
        let buffer = '';

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';
                for (const line of lines) {
                    if (!line.startsWith('data: ')) continue;
                    const data = line.slice(6).trim();
                    if (data === '[DONE]') continue;
                    try {
                        const parsed = JSON.parse(data);
                        const delta = parsed.choices?.[0]?.delta?.content;
                        if (delta) { fullText += delta; onChunk?.(delta); }
                    } catch { /* skip */ }
                }
            }
        } finally { reader.releaseLock(); }
        return { text: fullText, model: this.model };
    }

    async isAvailable() {
        return this.model.endsWith(':free') || !!this.apiKey;
    }

    getCapabilities() {
        return {
            provider: this._name, model: this.model,
            supportsStreaming: true, supportsTools: false, supportsVision: true,
            maxTokens: this.maxTokens, contextWindow: 128000,
        };
    }

    getModels() {
        return this.apiKey ? [...FREE_MODELS, ...PRO_MODELS] : FREE_MODELS;
    }

    getStatus() {
        const isFree = this.model.endsWith(':free');
        return {
            provider: this._name,
            available: isFree || !!this.apiKey,
            model: this.model,
            info: isFree ? 'Free (no key needed)' : (this.apiKey ? 'Ready' : 'API key required'),
        };
    }
}
