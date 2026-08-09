/**
 * Web Automation Toolkit — Provider Manager
 * =============================================
 * Registry + router for multiple LLM providers.
 * Stores config in chrome.storage.local under 'wat_provider_config'.
 * Ported from vibeclaw_extension/core/provider-manager.js.
 */

const STORAGE_KEY = 'wat_provider_config';

export class ProviderManager {
    constructor() {
        /** @type {Map<string, import('./provider-base.js').BaseProvider>} */
        this._providers = new Map();
        this._activeName = 'gemini-web'; // default
        this._initialized = false;
    }

    /**
     * Register a provider instance.
     * @param {string} name - Unique provider name
     * @param {import('./provider-base.js').BaseProvider} provider
     */
    registerProvider(name, provider) {
        this._providers.set(name, provider);
        console.log(`[ProviderManager] ✅ Registered: ${name} (model=${provider.model})`);
    }

    /**
     * Set the active provider.
     * @param {string} name
     */
    setActive(name) {
        if (!this._providers.has(name)) {
            throw new Error(`Provider "${name}" not registered. Available: ${[...this._providers.keys()].join(', ')}`);
        }
        this._activeName = name;
        console.log(`[ProviderManager] 🔄 Active provider → ${name}`);
        this._saveConfig();
        chrome.storage.local.set({ wat_active_provider: name }).catch(() => { });
    }

    /** Get active provider info for UI sync */
    getActive() {
        const provider = this.activeProvider;
        return {
            name: this._activeName,
            model: provider?.model || '',
        };
    }

    /** @returns {string} Active provider name */
    get activeName() { return this._activeName; }

    /** @returns {import('./provider-base.js').BaseProvider|null} Active provider instance */
    get activeProvider() {
        return this._providers.get(this._activeName) || null;
    }

    /**
     * Send prompt via active provider.
     * @param {string} prompt
     * @param {Object} [options]
     * @returns {Promise<import('./provider-base.js').ProviderResponse>}
     */
    async sendPrompt(prompt, options = {}) {
        const provider = this.activeProvider;
        if (!provider) {
            throw new Error(`No active provider: ${this._activeName}`);
        }
        return provider.sendPrompt(prompt, options);
    }

    /**
     * List all registered providers with status.
     * @returns {Promise<Array<Object>>}
     */
    async listProviders() {
        const entries = Array.from(this._providers.entries());
        const statuses = await Promise.allSettled(
            entries.map(([name, provider]) =>
                Promise.resolve(provider.getStatus()).then(status => ({
                    ...status,
                    active: name === this._activeName,
                    models: provider.getModels(),
                    capabilities: provider.getCapabilities(),
                })).catch(e => ({
                    provider: name, available: false, model: provider.model,
                    info: e.message, active: name === this._activeName,
                    models: provider.getModels(),
                    capabilities: provider.getCapabilities(),
                }))
            )
        );
        return statuses.map(s => s.status === 'fulfilled' ? s.value : s.reason);
    }

    /**
     * Get a specific provider by name.
     * @param {string} name
     * @returns {import('./provider-base.js').BaseProvider|null}
     */
    getProvider(name) {
        return this._providers.get(name) || null;
    }

    /**
     * Update provider config (API key, model, etc).
     * @param {string} providerName
     * @param {Object} config - {apiKey, model, ...}
     */
    async updateProviderConfig(providerName, config) {
        const provider = this._providers.get(providerName);
        if (!provider) {
            throw new Error(`Provider "${providerName}" not found`);
        }

        if (config.apiKey !== undefined) provider.apiKey = config.apiKey;
        if (config.model) provider.setModel(config.model);
        if (config.temperature !== undefined) provider.temperature = config.temperature;
        if (config.maxTokens !== undefined) provider.maxTokens = config.maxTokens;

        await this._saveConfig();
        console.log(`[ProviderManager] ⚙️ Updated config for ${providerName}`);
    }

    /**
     * Initialize from stored config.
     */
    async init() {
        if (this._initialized) return;
        try {
            const data = await chrome.storage.local.get(STORAGE_KEY);
            const config = data[STORAGE_KEY];
            if (config) {
                if (config.active && this._providers.has(config.active)) {
                    this._activeName = config.active;
                }
                if (config.providers) {
                    for (const [name, provConfig] of Object.entries(config.providers)) {
                        const provider = this._providers.get(name);
                        if (provider) {
                            if (provConfig.apiKey) provider.apiKey = provConfig.apiKey;
                            if (provConfig.model) provider.setModel(provConfig.model);
                        }
                    }
                }
                console.log(`[ProviderManager] 📂 Loaded config: active=${this._activeName}`);
            }
            chrome.storage.local.set({ wat_active_provider: this._activeName }).catch(() => { });
        } catch (e) {
            console.warn('[ProviderManager] ⚠️ Config load failed:', e.message);
        }
        this._initialized = true;
    }

    /**
     * Save current config to storage.
     */
    async _saveConfig() {
        try {
            const providers = {};
            for (const [name, provider] of this._providers) {
                providers[name] = {
                    apiKey: provider.apiKey || '',
                    model: provider.model || '',
                };
            }
            await chrome.storage.local.set({
                [STORAGE_KEY]: {
                    active: this._activeName,
                    providers,
                }
            });
        } catch (e) {
            console.warn('[ProviderManager] ⚠️ Config save failed:', e.message);
        }
    }
}

// Singleton
export const providerManager = new ProviderManager();
