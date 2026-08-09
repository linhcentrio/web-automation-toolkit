/**
 * Web Automation Toolkit — Gemini CLI Auth
 * ============================================
 * OAuth token management for Gemini CLI provider.
 * Loads Google OAuth tokens for cloudcode-pa API access.
 * Ported from vibeclaw_extension/core/providers/gemini-cli-auth.js.
 */

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const PROJECT_URL = 'https://cloudcode-pa.googleapis.com/v1alpha/users/me';
const STORAGE_KEY = 'wat_gemini_cli_auth';

// Gemini CLI uses Google's internal client IDs
const CLIENT_ID = '764086051850-6qr4p6gpi6hn506pt8ejuq83di341hur.apps.googleusercontent.com';
const CLIENT_SECRET = 'd-FL95Q19q7MQmFpd7hHD0Ty';

function decodeJwt(token) {
    try {
        const parts = token.split('.');
        if (parts.length < 2) return null;
        let payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        payload += '='.repeat((4 - payload.length % 4) % 4);
        return JSON.parse(atob(payload));
    } catch (e) { return null; }
}

export class GeminiCLIAuth {
    constructor() {
        this.accessToken = '';
        this.refreshTokenValue = '';
        this.email = null;
        this.projectId = null;
        this._initialized = false;
        this._refreshing = false;
    }

    async init() {
        if (this._initialized) return;
        try {
            const data = await chrome.storage.local.get(STORAGE_KEY);
            const stored = data[STORAGE_KEY];
            if (stored) {
                this.accessToken = stored.accessToken || '';
                this.refreshTokenValue = stored.refreshToken || '';
                this.projectId = stored.projectId || null;
                this._parseEmail();
                console.log(`[GeminiCLIAuth] 📂 Loaded: ${this.email || 'unknown'}`);
            }
        } catch (e) {
            console.warn('[GeminiCLIAuth] Init failed:', e.message);
        }
        this._initialized = true;
    }

    /**
     * Load tokens from JSON data.
     * Accepts formats:
     *   { access_token, refresh_token } -- direct
     *   { credentials: { access_token, refresh_token, ... } } -- gcloud CLI
     *   { tokens: { access_token, refresh_token } } -- custom
     */
    loadTokens(data) {
        const tokens = data.credentials || data.tokens || data;
        this.accessToken = tokens.access_token || '';
        this.refreshTokenValue = tokens.refresh_token || '';
        this._parseEmail();
        this._save();
        console.log(`[GeminiCLIAuth] ✅ Tokens loaded: ${this.email || 'unknown'}`);
    }

    get isAuthenticated() { return !!this.accessToken; }

    async ensureValidToken() {
        if (!this.accessToken) throw new Error('No Gemini CLI token loaded. Please load tokens.json.');

        const claims = decodeJwt(this.accessToken);
        if (claims?.exp && Date.now() / 1000 >= (claims.exp - 300)) {
            console.log('[GeminiCLIAuth] ⏰ Token expiring, refreshing...');
            await this.refreshToken();
        }
    }

    async refreshToken() {
        if (this._refreshing) return false;
        this._refreshing = true;

        try {
            if (!this.refreshTokenValue) return false;

            const response = await fetch(TOKEN_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    grant_type: 'refresh_token',
                    refresh_token: this.refreshTokenValue,
                    client_id: CLIENT_ID,
                    client_secret: CLIENT_SECRET,
                }),
            });

            if (response.ok) {
                const data = await response.json();
                this.accessToken = data.access_token || this.accessToken;
                if (data.refresh_token) this.refreshTokenValue = data.refresh_token;
                this._parseEmail();
                await this._save();
                console.log('[GeminiCLIAuth] 🔄 Token refreshed');
                return true;
            } else {
                console.warn(`[GeminiCLIAuth] Refresh failed: HTTP ${response.status}`);
                return false;
            }
        } catch (e) {
            console.warn('[GeminiCLIAuth] Refresh error:', e.message);
            return false;
        } finally {
            this._refreshing = false;
        }
    }

    /**
     * Fetch project ID from cloudcode API
     */
    async fetchProjectId() {
        if (this.projectId) return this.projectId;

        try {
            const response = await fetch(PROJECT_URL, {
                headers: { 'Authorization': `Bearer ${this.accessToken}` },
            });
            if (response.ok) {
                const data = await response.json();
                this.projectId = data.projectId || data.project_id || 'user-project';
                await this._save();
                return this.projectId;
            }
        } catch (e) {
            console.warn('[GeminiCLIAuth] Project ID fetch failed:', e.message);
        }
        return 'user-project';
    }

    buildHeaders() {
        return {
            'Authorization': `Bearer ${this.accessToken}`,
            'Content-Type': 'application/json',
            'x-goog-user-project': this.projectId || '',
        };
    }

    _parseEmail() {
        const claims = decodeJwt(this.accessToken);
        if (claims?.email) this.email = claims.email;
    }

    async _save() {
        try {
            await chrome.storage.local.set({
                [STORAGE_KEY]: {
                    accessToken: this.accessToken,
                    refreshToken: this.refreshTokenValue,
                    projectId: this.projectId,
                }
            });
        } catch (e) { /* ignore */ }
    }

    getInfo() {
        return {
            authenticated: this.isAuthenticated,
            email: this.email,
            projectId: this.projectId,
            hasRefreshToken: !!this.refreshTokenValue,
        };
    }
}

export const geminiCLIAuth = new GeminiCLIAuth();
