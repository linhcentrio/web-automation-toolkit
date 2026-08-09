/**
 * Web Automation Toolkit — Gemini CLI Provider
 * ================================================
 * Gemini via cloudcode-pa.googleapis.com v1internal API (Antigravity pattern).
 * Ported from vibeclaw_extension/core/providers/gemini-cli-provider.js.
 *
 * Key differences from Gemini API (API key):
 *   - Uses Google OAuth tokens (not API key)
 *   - Endpoint: cloudcode-pa.googleapis.com/v1internal
 *   - Request wrapping: { project, requestId, request, model, userAgent, requestType }
 *   - Endpoint fallback: primary → sandbox
 *   - Models: gemini-3-flash, gemini-3-pro, gemini-2.5-pro (no "models/" prefix)
 */

import { BaseProvider } from '../provider-base.js';
import { geminiCLIAuth } from './gemini-cli-auth.js';

const V1_INTERNAL_ENDPOINTS = [
    'https://cloudcode-pa.googleapis.com/v1internal',
    'https://daily-cloudcode-pa.sandbox.googleapis.com/v1internal',
];

const AVAILABLE_MODELS = [
    { name: 'gemini-3-flash', description: 'Gemini 3 Flash — fast, via CLI OAuth' },
    { name: 'gemini-3-pro', description: 'Gemini 3 Pro — powerful, via CLI OAuth' },
    { name: 'gemini-2.5-pro', description: 'Gemini 2.5 Pro — reasoning, via CLI OAuth' },
    { name: 'gemini-2.5-flash', description: 'Gemini 2.5 Flash — balanced' },
    { name: 'gemini-2.0-flash', description: 'Gemini 2.0 Flash — legacy' },
];

export class GeminiCLIProvider extends BaseProvider {
    constructor(config = {}) {
        super({
            name: 'gemini-cli',
            model: config.model || 'gemini-3-flash',
            temperature: config.temperature ?? 0.7,
            maxTokens: config.maxTokens ?? 8192,
        });
        this._currentEndpointIdx = 0;
    }

    async sendPrompt(prompt, options = {}) {
        await geminiCLIAuth.init();
        await geminiCLIAuth.ensureValidToken();

        const projectId = await geminiCLIAuth.fetchProjectId();

        const innerRequest = {
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
                temperature: this.temperature,
                maxOutputTokens: this.maxTokens,
            },
        };

        if (options.systemPrompt) {
            innerRequest.systemInstruction = { parts: [{ text: options.systemPrompt }] };
        }

        const wrappedBody = {
            project: projectId,
            requestId: `wat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            request: innerRequest,
            model: this.model,
            userAgent: 'web-automation-toolkit',
            requestType: 'agent',
        };

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 120000);
        if (options.abortSignal) {
            if (options.abortSignal.aborted) controller.abort();
            else options.abortSignal.addEventListener('abort', () => controller.abort(), { once: true });
        }

        try {
            const result = await this._callWithFallback(
                'streamGenerateContent', wrappedBody, 'alt=sse',
                controller.signal, options.onChunk
            );
            clearTimeout(timeoutId);
            return result;
        } catch (e) {
            clearTimeout(timeoutId);
            if (e.name === 'AbortError') throw new Error('Gemini CLI request aborted');
            throw e;
        }
    }

    async _callWithFallback(method, body, queryString, signal, onChunk) {
        const headers = geminiCLIAuth.buildHeaders();
        let lastError;

        for (let idx = 0; idx < V1_INTERNAL_ENDPOINTS.length; idx++) {
            const endpoint = V1_INTERNAL_ENDPOINTS[idx];
            let url = `${endpoint}:${method}`;
            if (queryString) url += `?${queryString}`;

            try {
                const response = await fetch(url, {
                    method: 'POST', headers,
                    body: JSON.stringify(body), signal,
                });

                if (response.ok) {
                    this._currentEndpointIdx = idx;
                    return await this._parseSSEResponse(response, onChunk);
                }

                if ([429, 408, 404].includes(response.status) || response.status >= 500) {
                    lastError = `Endpoint ${endpoint} → HTTP ${response.status}`;
                    continue;
                }

                const errorText = await response.text().catch(() => '');
                throw new Error(`Gemini CLI API error ${response.status}: ${errorText.slice(0, 200)}`);
            } catch (e) {
                if (e.name === 'AbortError') throw e;
                lastError = e.message;
                continue;
            }
        }
        throw new Error(`All Gemini CLI endpoints failed: ${lastError}`);
    }

    async _parseSSEResponse(response, onChunk) {
        const text = await response.text();
        const chunks = [];

        for (const line of text.split('\n')) {
            if (!line.startsWith('data: ')) continue;
            try {
                const data = JSON.parse(line.slice(6));
                const unwrapped = data.response || data;
                const candidates = unwrapped.candidates || [];
                if (candidates.length > 0) {
                    for (const part of (candidates[0].content?.parts || [])) {
                        if (part.text) {
                            chunks.push(part.text);
                            onChunk?.(part.text);
                        }
                    }
                }
            } catch (e) { /* skip */ }
        }

        return {
            text: chunks.join(''),
            model: this.model,
            metadata: { provider: 'gemini-cli' },
        };
    }

    async isAvailable() {
        await geminiCLIAuth.init();
        return geminiCLIAuth.isAuthenticated;
    }

    getCapabilities() {
        return {
            provider: 'gemini-cli', model: this.model,
            supportsStreaming: true, supportsTools: true, supportsVision: true,
            maxTokens: this.maxTokens, contextWindow: 1048576,
        };
    }

    getModels() { return AVAILABLE_MODELS; }

    async getStatus() {
        const available = await this.isAvailable().catch(() => false);
        const info = geminiCLIAuth.getInfo();
        return {
            provider: 'gemini-cli', available, model: this.model,
            info: available
                ? `${info.email || 'OAuth'} (project: ${info.projectId || '—'})`
                : 'Need OAuth tokens — load tokens.json',
            auth: info,
        };
    }
}
