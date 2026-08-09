/**
 * Web Automation Toolkit — Gemini API Provider
 * ================================================
 * Official Gemini API via API key (generativelanguage.googleapis.com).
 * Ported from vibeclaw_extension/core/providers/gemini-api-provider.js.
 *
 * Supports: gemini-2.5-pro, gemini-2.0-flash, gemini-2.0-flash-lite
 * Auth: API key from Google AI Studio
 * Streaming: SSE via streamGenerateContent
 */

import { BaseProvider } from '../provider-base.js';

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

const AVAILABLE_MODELS = [
    { name: 'gemini-2.5-pro', description: 'Gemini 2.5 Pro — reasoning, coding, multimodal' },
    { name: 'gemini-2.0-flash', description: 'Gemini 2.0 Flash — fast, balanced' },
    { name: 'gemini-2.0-flash-lite', description: 'Gemini 2.0 Flash Lite — cost-effective' },
    { name: 'gemini-1.5-pro', description: 'Gemini 1.5 Pro — 1M token context' },
    { name: 'gemini-1.5-flash', description: 'Gemini 1.5 Flash — fast, legacy' },
];

export class GeminiAPIProvider extends BaseProvider {
    constructor(config = {}) {
        super({
            name: 'gemini-api',
            model: config.model || 'gemini-2.0-flash',
            apiKey: config.apiKey || '',
            temperature: config.temperature ?? 0.7,
            maxTokens: config.maxTokens ?? 8192,
        });
    }

    async sendPrompt(prompt, options = {}) {
        if (!this.apiKey) {
            throw new Error('Gemini API key not configured. Get one from https://aistudio.google.com/apikey');
        }

        const url = `${API_BASE}/models/${this.model}:generateContent?key=${this.apiKey}`;

        const body = {
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
                temperature: this.temperature,
                maxOutputTokens: this.maxTokens,
            },
        };

        if (options.systemPrompt) {
            body.systemInstruction = { parts: [{ text: options.systemPrompt }] };
        }

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 60000);
        if (options.abortSignal) {
            if (options.abortSignal.aborted) controller.abort();
            else options.abortSignal.addEventListener('abort', () => controller.abort(), { once: true });
        }

        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal: controller.signal,
            });

            clearTimeout(timeoutId);

            if (!response.ok) {
                const errorText = await response.text().catch(() => '');
                throw new Error(`Gemini API error ${response.status}: ${errorText.slice(0, 200)}`);
            }

            const data = await response.json();
            let fullText = '';
            for (const candidate of (data.candidates || [])) {
                for (const part of (candidate.content?.parts || [])) {
                    if (part.text) fullText += part.text;
                }
            }

            if (fullText && options.onChunk) options.onChunk(fullText);

            const usageMetadata = data.usageMetadata || {};
            return {
                text: fullText,
                model: this.model,
                metadata: { provider: 'gemini-api' },
                usage: {
                    promptTokens: usageMetadata.promptTokenCount || 0,
                    completionTokens: usageMetadata.candidatesTokenCount || 0,
                    totalTokens: usageMetadata.totalTokenCount || 0,
                },
            };
        } catch (e) {
            clearTimeout(timeoutId);
            if (e.name === 'AbortError') throw new Error('Gemini API request aborted');
            throw e;
        }
    }

    async isAvailable() { return !!this.apiKey; }

    getCapabilities() {
        return {
            provider: 'gemini-api', model: this.model,
            supportsStreaming: true, supportsTools: true, supportsVision: true,
            maxTokens: this.maxTokens,
            contextWindow: this.model.includes('1.5') ? 1000000 : 1048576,
        };
    }

    getModels() { return AVAILABLE_MODELS; }

    async getStatus() {
        return {
            provider: 'gemini-api',
            available: await this.isAvailable(),
            model: this.model,
            info: this.apiKey ? 'API Key configured' : 'Need API key from aistudio.google.com',
        };
    }
}
