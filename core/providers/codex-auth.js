/**
 * Web Automation Toolkit — Codex OAuth Auth Manager
 * =====================================================
 * Manages OpenAI Codex OAuth tokens with multi-account pool support.
 * Ported from vibeclaw_extension/core/providers/codex-auth.js.
 *
 * Token sources:
 *   1. 🔐 Device Code Login (in-browser, like `codex auth login`)
 *   2. 📁 Multi-account pool JSON
 *   3. 📁 Single auth.json (from `codex auth login` CLI)
 *   4. 🔑 Manual API key input
 *   5. 💾 chrome.storage.local (persisted)
 */

const TOKEN_URL = 'https://auth.openai.com/oauth/token';
const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const STORAGE_KEY = 'wat_codex_auth';
const POOL_STORAGE_KEY = 'wat_codex_pool';

const AUTH_BASE_URL = 'https://auth.openai.com';
const USERCODE_URL = `${AUTH_BASE_URL}/api/accounts/deviceauth/usercode`;
const TOKEN_POLL_URL = `${AUTH_BASE_URL}/api/accounts/deviceauth/token`;
const VERIFICATION_URL = `${AUTH_BASE_URL}/codex/device`;
const POLL_INTERVAL_MS = 5000;
const MAX_POLL_TIME_MS = 15 * 60 * 1000;

function decodeJwt(token) {
    try {
        const parts = token.split('.');
        if (parts.length < 2) return null;
        let payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        payload += '='.repeat((4 - payload.length % 4) % 4);
        return JSON.parse(atob(payload));
    } catch (e) { return null; }
}

export class CodexAuth {
    constructor() {
        this.accessToken = '';
        this.refreshTokenValue = '';
        this.idToken = '';
        this.accountId = '';
        this.email = null;
        this.planType = null;
        this._pool = [];
        this._activeIdx = 0;
        this._initialized = false;
        this._loginAbort = null;
        this._loginState = null;
        this._refreshTimer = null;
        this._refreshing = false;
    }

    async init() {
        if (this._initialized) return;
        try {
            const poolData = await chrome.storage.local.get(POOL_STORAGE_KEY);
            if (poolData[POOL_STORAGE_KEY]?.length) {
                this._pool = poolData[POOL_STORAGE_KEY];
                this._activeIdx = 0;
                this._activateAccount(0);
                console.log(`[CodexAuth] 📂 Pool: ${this._pool.length} accounts, active: ${this.email}`);
            } else {
                const data = await chrome.storage.local.get(STORAGE_KEY);
                const stored = data[STORAGE_KEY];
                if (stored) {
                    this.accessToken = stored.accessToken || '';
                    this.refreshTokenValue = stored.refreshToken || '';
                    this.idToken = stored.idToken || '';
                    this.accountId = stored.accountId || '';
                    this._parseTokenClaims();
                    console.log(`[CodexAuth] 📂 Loaded: ${this.email || 'unknown'}`);
                }
            }
        } catch (e) { console.warn('[CodexAuth] Init failed:', e.message); }
        this._initialized = true;
        this._startBackgroundRefresh();
    }

    loadPool(data) {
        let accounts = [];
        if (data.accounts && Array.isArray(data.accounts)) accounts = data.accounts;
        else if (Array.isArray(data)) accounts = data;
        else if (data.tokens || data.access_token) accounts = [{ auth: data.tokens ? data : { tokens: data } }];
        else if (data.chatgpt) accounts = [{ auth: { tokens: data.chatgpt } }];
        else throw new Error('Unsupported format');

        this._pool = accounts.map((acc, i) => {
            const tokens = acc.auth?.tokens || acc.tokens || acc;
            const at = tokens.access_token || '';
            const rt = tokens.refresh_token || '';
            const it = tokens.id_token || '';
            const aid = tokens.account_id || '';
            let email = acc.profile_dir || null;
            let plan = null;
            const claims = decodeJwt(it || at);
            if (claims) {
                email = email || claims.email || null;
                plan = (claims['https://api.openai.com/auth'] || {}).chatgpt_plan_type || null;
            }
            return {
                email: email || `account-${i}`, accessToken: at, refreshToken: rt,
                idToken: it, accountId: aid, plan: plan || 'unknown',
                rateLimited: false, lastUsed: 0,
            };
        });

        if (this._pool.length === 0) throw new Error('No valid accounts found');
        this._activeIdx = 0;
        this._activateAccount(0);
        this._savePool();
        console.log(`[CodexAuth] ✅ Pool: ${this._pool.length} accounts`);
    }

    loadFromAuthData(authData) { this.loadPool(authData); }

    _activateAccount(idx) {
        if (idx < 0 || idx >= this._pool.length) return;
        const acc = this._pool[idx];
        this._activeIdx = idx;
        this.accessToken = acc.accessToken;
        this.refreshTokenValue = acc.refreshToken;
        this.idToken = acc.idToken;
        this.accountId = acc.accountId;
        this.email = acc.email;
        this.planType = acc.plan;
        acc.lastUsed = Date.now();
        this._save();
    }

    rotateAccount() {
        if (this._pool.length <= 1) return false;
        this._pool[this._activeIdx].rateLimited = true;
        for (let i = 1; i < this._pool.length; i++) {
            const nextIdx = (this._activeIdx + i) % this._pool.length;
            if (!this._pool[nextIdx].rateLimited) {
                this._activateAccount(nextIdx);
                this._savePool();
                return true;
            }
        }
        this._pool.forEach(a => a.rateLimited = false);
        this._activateAccount((this._activeIdx + 1) % this._pool.length);
        this._savePool();
        return true;
    }

    setApiKey(apiKey) {
        this.accessToken = apiKey;
        this.refreshTokenValue = '';
        this.idToken = '';
        this.email = null;
        this.planType = null;
        this._pool = [];
        this._save();
    }

    // Device Code Login
    async startDeviceLogin() {
        this.cancelLogin();
        this._loginAbort = new AbortController();
        const response = await fetch(USERCODE_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ client_id: CLIENT_ID }),
            signal: this._loginAbort.signal,
        });
        if (!response.ok) throw new Error(`Device code failed: HTTP ${response.status}`);
        const data = await response.json();
        const userCode = data.user_code || data.usercode || '';
        const deviceAuthId = data.device_auth_id || '';
        this._loginState = { phase: 'waiting', userCode, verificationUrl: VERIFICATION_URL, deviceAuthId };
        return { userCode, verificationUrl: VERIFICATION_URL, deviceAuthId };
    }

    async pollForAuthorization() {
        if (!this._loginState?.deviceAuthId) throw new Error('No login in progress.');
        const { deviceAuthId, userCode } = this._loginState;
        const startTime = Date.now();
        const signal = this._loginAbort?.signal;
        this._loginState.phase = 'polling';

        while (Date.now() - startTime < MAX_POLL_TIME_MS) {
            if (signal?.aborted) throw new Error('Login cancelled');
            try {
                const response = await fetch(TOKEN_POLL_URL, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ device_auth_id: deviceAuthId, user_code: userCode }),
                    signal,
                });
                if (response.status === 200) {
                    const authResponse = await response.json();
                    const tokens = await this._exchangeCodeForTokens(authResponse.authorization_code, authResponse.code_verifier);
                    this.accessToken = tokens.access_token || '';
                    this.refreshTokenValue = tokens.refresh_token || '';
                    this.idToken = tokens.id_token || '';
                    this._parseTokenClaims();
                    await this._save();
                    this._loginState = { phase: 'done' };
                    return { success: true, email: this.email, plan: this.planType };
                }
            } catch (e) {
                if (e.name === 'AbortError') throw e;
            }
            await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
        }
        throw new Error('Login timed out (15 min).');
    }

    async _exchangeCodeForTokens(authCode, codeVerifier) {
        const response = await fetch(TOKEN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                client_id: CLIENT_ID, grant_type: 'authorization_code',
                code: authCode, redirect_uri: `${AUTH_BASE_URL}/deviceauth/callback`,
                code_verifier: codeVerifier,
            }),
        });
        if (!response.ok) throw new Error(`Token exchange failed: HTTP ${response.status}`);
        return response.json();
    }

    cancelLogin() {
        if (this._loginAbort) { this._loginAbort.abort(); this._loginAbort = null; }
        this._loginState = null;
    }

    _parseTokenClaims() {
        const token = this.idToken || this.accessToken;
        if (!token) return;
        const claims = decodeJwt(token);
        if (!claims) return;
        this.email = claims.email || null;
        const auth = claims['https://api.openai.com/auth'] || {};
        this.planType = auth.chatgpt_plan_type || null;
        if (!this.accountId) this.accountId = auth.chatgpt_account_id || '';
    }

    _tokenExpiresWithin(token, marginSec = 300) {
        if (!token) return true;
        const claims = decodeJwt(token);
        if (!claims?.exp) return false;
        return Date.now() / 1000 >= (claims.exp - marginSec);
    }

    get isExpired() { return !this.accessToken || this._tokenExpiresWithin(this.accessToken, 60); }
    get needsProactiveRefresh() { return this.accessToken && this._tokenExpiresWithin(this.accessToken, 300); }
    get isAuthenticated() { return !!this.accessToken; }

    async ensureValidToken() {
        if (!this.accessToken) throw new Error('No Codex token. Login or load accounts.');
        if (this.needsProactiveRefresh) {
            if (await this.refreshToken()) return;
            if (this._pool.length > 1 && this.rotateAccount()) return;
            if (!this.isExpired) return;
            throw new Error('Token expired and refresh failed.');
        }
    }

    async refreshToken() {
        if (this._refreshing) return false;
        this._refreshing = true;
        try {
            if (this._pool.length > 0) {
                const acc = this._pool[this._activeIdx];
                if (!acc?.refreshToken) return false;
                const response = await fetch(TOKEN_URL, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: acc.refreshToken, client_id: CLIENT_ID }),
                });
                if (response.ok) {
                    const data = await response.json();
                    acc.accessToken = data.access_token || acc.accessToken;
                    if (data.id_token) acc.idToken = data.id_token;
                    if (data.refresh_token) acc.refreshToken = data.refresh_token;
                    acc.rateLimited = false;
                    this._activateAccount(this._activeIdx);
                    this._savePool();
                    return true;
                }
                return false;
            }
            if (!this.refreshTokenValue) return false;
            const response = await fetch(TOKEN_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: this.refreshTokenValue, client_id: CLIENT_ID }),
            });
            if (response.ok) {
                const data = await response.json();
                this.accessToken = data.access_token || '';
                if (data.id_token) this.idToken = data.id_token;
                if (data.refresh_token) this.refreshTokenValue = data.refresh_token;
                this._parseTokenClaims();
                await this._save();
                return true;
            }
        } catch (e) {
            console.warn('[CodexAuth] Refresh error:', e.message);
        } finally {
            this._refreshing = false;
        }
        return false;
    }

    async handleAuthError() {
        if (await this.refreshToken()) return true;
        if (this._pool.length > 1 && this.rotateAccount()) return true;
        return false;
    }

    _startBackgroundRefresh() {
        if (this._refreshTimer) clearInterval(this._refreshTimer);
        if (this._pool.length === 0 && !this.refreshTokenValue) return;
        this._refreshTimer = setInterval(() => {
            this.refreshToken().catch(() => { });
        }, 30 * 60 * 1000);
    }

    buildHeaders() {
        const headers = {
            'Authorization': `Bearer ${this.accessToken}`,
            'Content-Type': 'application/json',
            'Accept': 'text/event-stream',
            'OpenAI-Beta': 'responses=experimental',
            'originator': 'codex_cli_rs',
        };
        if (this.accountId) headers['chatgpt-account-id'] = this.accountId;
        return headers;
    }

    async _save() {
        try {
            await chrome.storage.local.set({
                [STORAGE_KEY]: {
                    accessToken: this.accessToken, refreshToken: this.refreshTokenValue,
                    idToken: this.idToken, accountId: this.accountId,
                }
            });
        } catch (e) { /* ignore */ }
    }

    async _savePool() {
        try {
            await chrome.storage.local.set({ [POOL_STORAGE_KEY]: this._pool });
        } catch (e) { /* ignore */ }
    }

    getInfo() {
        return {
            authenticated: this.isAuthenticated, expired: this.isExpired,
            email: this.email, plan: this.planType,
            hasRefreshToken: !!this.refreshTokenValue,
            poolSize: this._pool.length, activeIdx: this._activeIdx,
            pool: this._pool.map((a, i) => ({
                idx: i, email: a.email, plan: a.plan,
                active: i === this._activeIdx, rateLimited: a.rateLimited,
            })),
        };
    }

    getLoginState() { return this._loginState || { phase: 'idle' }; }
}

export const codexAuth = new CodexAuth();
