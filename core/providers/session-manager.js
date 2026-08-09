/**
 * Web Automation Toolkit — Gemini Session Manager
 * ===================================================
 * Cookie-based auth for Gemini Web (reverse-engineered).
 * Extracts session from a logged-in gemini.google.com tab.
 * Ported from vibeclaw_extension/core/session-manager.js.
 *
 * Features:
 *   - CDP cookie extraction (SAPISID, SID, etc.)
 *   - AT token (SNlM0e) + build label (cfb2h) extraction
 *   - SAPISIDHASH authorization header generation
 *   - Cookie rotation via RotateCookies endpoint
 *   - Session persistence in chrome.storage.local
 */

const STORAGE_KEY = 'wat_gemini_session';
const COOKIE_CACHE_KEY = 'wat_cookie_cache';
const REFRESH_ALARM = 'wat_cookie_refresh';
const REFRESH_INTERVAL_MINUTES = 9;

class GeminiSession {
    constructor(data = {}) {
        this.atValue = data.atValue || '';
        this.blValue = data.blValue || '';
        this.sessionId = data.sessionId || '';
        this.cookies = data.cookies || {};
        this.accountPrefix = data.accountPrefix || '';
        this.extractedAt = data.extractedAt || Date.now();
    }

    isValid() {
        return !!(this.blValue);
    }

    isExpired(maxAgeMs = 30 * 60 * 1000) {
        return Date.now() - this.extractedAt > maxAgeMs;
    }
}

export class SessionManager {
    constructor() {
        this.session = null;
        this._refreshAlarmActive = false;
        this._alarmListenerBound = false;
    }

    async extractSession() {
        console.log('[WAT-Session] 🔐 Extracting Gemini session...');

        // 1. Find Gemini tab
        let tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
        if (tabs.length === 0) {
            console.log('[WAT-Session] ⚠️ No Gemini tab found, opening one...');
            const newTab = await chrome.tabs.create({ url: 'https://gemini.google.com/', active: false });
            await new Promise(r => setTimeout(r, 6000));
            tabs = [newTab];
        }
        const tab = tabs[0];

        // Extract multi-account prefix
        let accountPrefix = '';
        if (tab.url) {
            const prefixMatch = tab.url.match(/gemini\.google\.com(\/u\/\d+)/);
            if (prefixMatch) accountPrefix = prefixMatch[1];
        }

        // 2. Extract cookies
        const cookies = await this._extractCookies();

        // 3. Extract AT token + build label via chrome.scripting
        let results;
        try {
            results = await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                func: () => {
                    const html = document.documentElement.outerHTML.substring(0, 200000);

                    // AT token — SNlM0e first, thykhd fallback
                    let atValue = '';
                    const atMatch = html.match(/"SNlM0e":"([^"]+)"/);
                    if (atMatch) {
                        atValue = atMatch[1];
                    } else {
                        try { atValue = window.WIZ_global_data?.SNlM0e || ''; } catch (e) { }
                    }
                    if (!atValue) {
                        const thyMatch = html.match(/"thykhd":"([^"]+)"/);
                        if (thyMatch) atValue = thyMatch[1];
                    }

                    // Session ID (f.sid)
                    let sessionId = '';
                    const sidMatch = html.match(/"FdrFJe":"(-?\d+)"/);
                    if (sidMatch) sessionId = sidMatch[1];
                    else {
                        try { sessionId = window.WIZ_global_data?.FdrFJe || String(Date.now()); } catch (e) { sessionId = String(Date.now()); }
                    }

                    // Build version (cfb2h)
                    let blValue = '';
                    const blMatch = html.match(/"cfb2h":"([^"]+)"/);
                    if (blMatch) blValue = blMatch[1];
                    else blValue = 'boq_assistant-bard-web-server_20260312.00_p0';

                    return { atValue, blValue, sessionId };
                },
                world: 'MAIN'
            });
        } catch (scriptError) {
            if (scriptError.message?.includes('Cannot access') || scriptError.message?.includes('permission')) {
                console.log('[WAT-Session] ⚠️ Permission error, reloading tab...');
                await chrome.tabs.reload(tab.id);
                await new Promise(r => setTimeout(r, 5000));
                results = await chrome.scripting.executeScript({
                    target: { tabId: tab.id },
                    func: () => {
                        const html = document.documentElement.outerHTML.substring(0, 200000);
                        let atValue = '';
                        const atMatch = html.match(/"SNlM0e":"([^"]+)"/);
                        if (atMatch) atValue = atMatch[1];
                        else { try { atValue = window.WIZ_global_data?.SNlM0e || ''; } catch (e) { } }
                        if (!atValue) { const thyMatch = html.match(/"thykhd":"([^"]+)"/); if (thyMatch) atValue = thyMatch[1]; }
                        let sessionId = '';
                        const sidMatch = html.match(/"FdrFJe":"(-?\d+)"/);
                        if (sidMatch) sessionId = sidMatch[1]; else sessionId = String(Date.now());
                        let blValue = '';
                        const blMatch = html.match(/"cfb2h":"([^"]+)"/);
                        if (blMatch) blValue = blMatch[1]; else blValue = 'boq_assistant-bard-web-server_20260312.00_p0';
                        return { atValue, blValue, sessionId };
                    },
                    world: 'MAIN'
                });
            } else {
                throw scriptError;
            }
        }

        const [result] = results;
        if (!result?.result?.blValue) {
            throw new Error('Cannot extract BL value. Please login to gemini.google.com first.');
        }

        this.session = new GeminiSession({
            ...result.result,
            accountPrefix,
            cookies,
            extractedAt: Date.now()
        });

        await this._saveSession();
        await this._startCookieRotation();
        console.log(`[WAT-Session] ✅ Session extracted (AT=${this.session.atValue ? 'yes' : 'no'}, BL=${this.session.blValue.substring(0, 30)}...)`);
        return this.session;
    }

    async getSession() {
        if (this.session?.isValid() && !this.session.isExpired()) return this.session;

        const loaded = await this._loadSession();
        if (loaded?.isValid() && !loaded.isExpired()) {
            this.session = loaded;
            return this.session;
        }

        return await this.extractSession();
    }

    invalidate() {
        this.session = null;
        console.log('[WAT-Session] 🔄 Session invalidated');
    }

    async buildSapisidHash() {
        const session = await this.getSession();
        const sapisid = session.cookies['SAPISID'] || session.cookies['__Secure-1PAPISID'];
        return await this._generateSapisidHash(sapisid);
    }

    buildCookieHeader() {
        if (!this.session?.cookies) return '';
        return Object.entries(this.session.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    }

    // ==================== Private Methods ====================

    async _extractCookies() {
        const RELEVANT = new Set([
            'SAPISID', '__Secure-1PAPISID', '__Secure-3PAPISID',
            'SID', '__Secure-1PSID', '__Secure-3PSID',
            'SSID', '__Secure-1PSIDTS', '__Secure-3PSIDTS',
            'HSID', 'APISID', 'NID', '__Secure-1PSIDCC', '__Secure-3PSIDCC',
            '1P_JAR', 'SIDCC'
        ]);
        try {
            const cookies = await chrome.cookies.getAll({ domain: '.google.com' });
            const map = {};
            cookies.forEach(c => { if (RELEVANT.has(c.name)) map[c.name] = c.value; });
            console.log(`[WAT-Session] 🍪 ${Object.keys(map).length} relevant cookies extracted`);
            return map;
        } catch (e) {
            console.warn('[WAT-Session] Cookie extraction failed:', e.message);
            return {};
        }
    }

    async _generateSapisidHash(sapisid) {
        if (!sapisid) return null;
        const timestamp = Math.floor(Date.now() / 1000);
        const input = `${timestamp} ${sapisid} https://gemini.google.com`;
        const encoder = new TextEncoder();
        const data = encoder.encode(input);
        const hashBuffer = await crypto.subtle.digest('SHA-1', data);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
        return `${timestamp}_${hashHex}`;
    }

    async _saveSession() {
        if (!this.session) return;
        await chrome.storage.local.set({
            [STORAGE_KEY]: {
                atValue: this.session.atValue, blValue: this.session.blValue,
                sessionId: this.session.sessionId, cookies: this.session.cookies,
                accountPrefix: this.session.accountPrefix, extractedAt: this.session.extractedAt
            }
        });
    }

    async _loadSession() {
        try {
            const result = await chrome.storage.local.get(STORAGE_KEY);
            if (result[STORAGE_KEY]) return new GeminiSession(result[STORAGE_KEY]);
        } catch (e) { console.warn('[WAT-Session] Load failed:', e); }
        return null;
    }

    async _startCookieRotation() {
        if (this._refreshAlarmActive) return;
        await chrome.alarms.create(REFRESH_ALARM, { periodInMinutes: REFRESH_INTERVAL_MINUTES });
        this._refreshAlarmActive = true;

        if (!this._alarmListenerBound) {
            this._alarmListenerBound = true;
            chrome.alarms.onAlarm.addListener(async (alarm) => {
                if (alarm.name === REFRESH_ALARM) await this._rotateCookies();
            });
        }
        console.log(`[WAT-Session] ⏰ Cookie rotation started (every ${REFRESH_INTERVAL_MINUTES}min)`);
    }

    async _rotateCookies() {
        try {
            const cache = await chrome.storage.local.get(COOKIE_CACHE_KEY);
            if (Date.now() - (cache[COOKIE_CACHE_KEY]?.timestamp || 0) < 60000) return;

            const response = await fetch('https://accounts.google.com/RotateCookies', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '[000,"-0000000000000000000"]',
                credentials: 'include'
            });

            if (response.ok) {
                const cookies = await this._extractCookies();
                if (this.session) {
                    this.session.cookies = cookies;
                    this.session.extractedAt = Date.now();
                    await this._saveSession();
                }
                await chrome.storage.local.set({ [COOKIE_CACHE_KEY]: { timestamp: Date.now() } });
                console.log('[WAT-Session] 🔄 Cookies rotated');
            } else if (response.status === 401) {
                this.invalidate();
            }
        } catch (e) {
            console.warn('[WAT-Session] Rotation error:', e.message);
        }
    }
}

export const sessionManager = new SessionManager();
