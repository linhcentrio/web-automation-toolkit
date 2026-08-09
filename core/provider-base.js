/**
 * Web Automation Toolkit — Provider Base Class
 * ================================================
 * Abstract base class for all LLM providers.
 * Copied from vibeclaw_extension/core/provider-base.js.
 */

/**
 * @typedef {Object} ProviderCapabilities
 * @property {string} provider - Provider name
 * @property {string} model - Active model name
 * @property {boolean} supportsStreaming - SSE/chunked streaming
 * @property {boolean} supportsTools - Native tool/function calling
 * @property {boolean} supportsVision - Image input
 * @property {number} maxTokens - Max output tokens
 * @property {number} contextWindow - Max context window
 */

/**
 * @typedef {Object} ProviderResponse
 * @property {string} text - Response text
 * @property {Object} [metadata] - Provider-specific metadata
 * @property {string} [model] - Model used
 * @property {Object} [usage] - Token usage {promptTokens, completionTokens, totalTokens}
 */

export class BaseProvider {
    /**
     * @param {Object} config
     * @param {string} config.model - Model name
     * @param {string} [config.apiKey] - API key
     * @param {number} [config.temperature=0.7] - Temperature
     * @param {number} [config.maxTokens=4096] - Max tokens
     */
    constructor(config = {}) {
        this.model = config.model || '';
        this.apiKey = config.apiKey || '';
        this.temperature = config.temperature ?? 0.7;
        this.maxTokens = config.maxTokens ?? 4096;
        this._name = config.name || 'unknown';
    }

    /** @returns {string} Provider name identifier */
    get name() { return this._name; }

    /**
     * Send a prompt and get response.
     * @param {string} prompt - User prompt text
     * @param {Object} [options] - Provider-specific options
     * @param {Function} [options.onChunk] - Streaming callback(text)
     * @param {AbortSignal} [options.abortSignal] - Abort signal
     * @param {Array} [options.attachments] - Multimodal attachments
     * @returns {Promise<ProviderResponse>}
     */
    async sendPrompt(prompt, options = {}) {
        throw new Error(`${this._name}.sendPrompt() not implemented`);
    }

    /**
     * Check if this provider is available and configured.
     * @returns {Promise<boolean>}
     */
    async isAvailable() {
        throw new Error(`${this._name}.isAvailable() not implemented`);
    }

    /**
     * Get provider capabilities.
     * @returns {ProviderCapabilities}
     */
    getCapabilities() {
        return {
            provider: this._name,
            model: this.model,
            supportsStreaming: false,
            supportsTools: false,
            supportsVision: false,
            maxTokens: this.maxTokens,
            contextWindow: 0,
        };
    }

    /**
     * Get available models for this provider.
     * @returns {Array<{name: string, description: string}>}
     */
    getModels() {
        return [];
    }

    /**
     * Set the active model.
     * @param {string} modelName
     */
    setModel(modelName) {
        this.model = modelName;
    }

    /**
     * Get current status for UI display.
     * @returns {Object} {available, model, info}
     */
    async getStatus() {
        const available = await this.isAvailable().catch(() => false);
        return {
            provider: this._name,
            available,
            model: this.model,
            info: available ? 'Ready' : 'Not configured',
        };
    }
}
