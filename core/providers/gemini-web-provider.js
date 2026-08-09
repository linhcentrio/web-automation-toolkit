/**
 * Web Automation Toolkit — Gemini Web Provider (Reverse-Engineered)
 * ===================================================================
 * Uses gemini.google.com's internal StreamGenerate API.
 * Requires user to be logged into gemini.google.com in the browser.
 * Ported from vibeclaw_extension/core/gemini-engine.js.
 *
 * Auth: Session cookies (auto-extracted from Gemini tab)
 * Endpoint: gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate
 * Payload: March 2026 format (73-element inner array)
 * Streaming: rt=c mode
 */

import { BaseProvider } from '../provider-base.js';
import { sessionManager } from './session-manager.js';

const GEMINI_BASE = 'https://gemini.google.com';
const CHAT_ENDPOINT = '/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate';

let _requestId = 100000;

// Restore _requestId from storage
(async () => {
    try {
        const stored = await chrome.storage.local.get('wat_request_id');
        if (stored.wat_request_id && stored.wat_request_id > _requestId) {
            _requestId = stored.wat_request_id;
        }
    } catch (e) { /* ignore */ }
})();

function getNextRequestId() {
    _requestId += 1;
    if (_requestId % 10 === 0) {
        chrome.storage.local.set({ wat_request_id: _requestId }).catch(() => { });
    }
    return _requestId;
}

function generateUUID() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
        return crypto.randomUUID().toUpperCase();
    }
    const hex = () => Math.random().toString(16).substring(2, 10).toUpperCase();
    return `${hex()}-${hex().slice(0, 4)}-${hex().slice(0, 4)}-${hex().slice(0, 4)}-${hex()}${hex().slice(0, 4)}`;
}

const AVAILABLE_MODELS = [
    { name: 'gemini-3.1-pro', description: 'Gemini 3.1 Pro — deep reasoning (Web)' },
    { name: 'gemini-3.0-flash', description: 'Gemini 3.0 Flash — fast, default (Web)' },
    { name: 'gemini-3.0-flash-thinking', description: 'Gemini 3.0 Flash Thinking — step-by-step (Web)' },
];

export class GeminiWebProvider extends BaseProvider {
    constructor(config = {}) {
        super({
            name: 'gemini-web',
            model: config.model || 'gemini-3.0-flash',
            temperature: config.temperature ?? 0.7,
            maxTokens: config.maxTokens ?? 8192,
        });
        // Conversation context for multi-turn
        this._conversationId = null;
        this._responseId = null;
    }

    async sendPrompt(prompt, options = {}) {
        const maxRetries = options.retries ?? 3;
        let lastError;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                if (attempt > 0) {
                    const delay = Math.min(attempt * 2000, 10000);
                    console.log(`[GeminiWeb] 🔄 Retry ${attempt}/${maxRetries} after ${delay}ms...`);
                    await new Promise(r => setTimeout(r, delay));
                }
                return await this._doSendPrompt(prompt, options);
            } catch (error) {
                lastError = error;
                console.warn(`[GeminiWeb] ⚠️ Attempt ${attempt + 1} failed:`, error.message);

                if (error.status === 429) {
                    const delay = Math.min((attempt + 2) * 5000, 30000);
                    await new Promise(r => setTimeout(r, delay));
                } else if ([400, 401, 403].includes(error.status)) {
                    sessionManager.invalidate();
                    this._conversationId = null;
                    this._responseId = null;
                    await sessionManager.extractSession();
                }
            }
        }
        throw lastError;
    }

    async _doSendPrompt(prompt, options) {
        const session = await sessionManager.getSession();

        const url = this._buildUrl(session);
        const headers = await this._buildHeaders(session);
        const payload = this._buildPayload(prompt, session);

        console.log(`[GeminiWeb] 📤 Sending: ${prompt.slice(0, 80)}...`);

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 60000);
        if (options.abortSignal) {
            if (options.abortSignal.aborted) controller.abort();
            else options.abortSignal.addEventListener('abort', () => controller.abort(), { once: true });
        }

        try {
            const response = await fetch(url, {
                method: 'POST',
                headers,
                body: payload,
                credentials: 'include',
                signal: controller.signal
            });
            clearTimeout(timeoutId);

            // Session expired → auto retry after refresh
            if (response.status === 401 || response.status === 403) {
                console.log('[GeminiWeb] ⚠️ Session expired, refreshing...');
                sessionManager.invalidate();
                await sessionManager.extractSession();
                const newSession = await sessionManager.getSession();
                const retryUrl = this._buildUrl(newSession);
                const retryHeaders = await this._buildHeaders(newSession);
                const retryResponse = await fetch(retryUrl, {
                    method: 'POST', headers: retryHeaders, body: payload,
                    credentials: 'include', signal: controller.signal
                });
                if (retryResponse.ok) {
                    const retryText = await retryResponse.text();
                    const result = this._parseResponse(retryText);
                    if (result.text && options.onChunk) options.onChunk(result.text);
                    this._updateConversation(result);
                    return { text: result.text || '', model: this.model, metadata: { provider: 'gemini-web' } };
                }
                const error = new Error(`Gemini Web error: ${response.status}`);
                error.status = response.status;
                throw error;
            }

            if (response.status === 400) {
                sessionManager.invalidate();
                this._conversationId = null;
                this._responseId = null;
                const error = new Error('Gemini Web error: 400 (bad request)');
                error.status = 400;
                throw error;
            }

            if (!response.ok) {
                const errorText = await response.text();
                throw new Error(`HTTP ${response.status}: ${errorText.slice(0, 200)}`);
            }

            const rawText = await response.text();
            const result = this._parseResponse(rawText);

            // Detect error [13] = rate limit
            if (!result.text && rawText.includes('[13]')) {
                this._conversationId = null;
                this._responseId = null;
                const error = new Error('Gemini rate limit (error [13]). Wait a moment.');
                error.status = 429;
                throw error;
            }

            if (result.text && options.onChunk) options.onChunk(result.text);
            this._updateConversation(result);
            return { text: result.text || '', model: this.model, metadata: { provider: 'gemini-web' } };

        } catch (e) {
            clearTimeout(timeoutId);
            throw e;
        }
    }

    /** Build request URL with session params */
    _buildUrl(session) {
        const params = new URLSearchParams({
            bl: session.blValue,
            'f.sid': session.sessionId || '',
            hl: 'vi',
            _reqid: String(getNextRequestId()),
            rt: 'c'
        });
        return `${GEMINI_BASE}${session.accountPrefix || ''}${CHAT_ENDPOINT}?${params}`;
    }

    /** Build headers with SAPISIDHASH auth */
    async _buildHeaders(session) {
        const sapisidHash = await sessionManager.buildSapisidHash();
        const cookieHeader = sessionManager.buildCookieHeader();

        const headers = {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            'X-Same-Domain': '1',
            'Origin': 'https://gemini.google.com',
            'Referer': 'https://gemini.google.com/',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/145.0.0.0 Safari/537.36',
            'x-goog-ext-525001261-jspb': '[1,null,null,null,null,null,null,null,[4],null,null,3]',
            'x-goog-ext-525005358-jspb': `["${generateUUID()}",1]`,
            'x-goog-ext-73010989-jspb': '[0]',
            'x-goog-ext-73010990-jspb': '[0]'
        };

        if (sapisidHash) headers['Authorization'] = `SAPISIDHASH ${sapisidHash}`;
        if (cookieHeader) headers['Cookie'] = cookieHeader;

        return headers;
    }

    /** Build March 2026 format payload (73-element inner array) */
    _buildPayload(prompt, session) {
        const requestUuid = generateUUID();

        // Conversation context — 10 elements
        const context = this._conversationId && this._responseId
            ? [this._conversationId, this._responseId, '', null, null, null, null, null, null, '']
            : ['', '', '', null, null, null, null, null, null, ''];

        // Message element
        const messageElement = [prompt, 0, null, null, null, null, 0];

        // 73-element inner array
        const innerPayload = JSON.stringify([
            messageElement,                            // [0] message
            ['vi'],                                    // [1] language
            context,                                   // [2] conversation context
            null,                                      // [3] proof token
            null, null,                                // [4-5]
            [1],                                       // [6]
            1,                                         // [7]
            null, null,                                // [8-9]
            1,                                         // [10]
            0,                                         // [11]
            null, null, null, null, null,               // [12-16]
            null,                                      // [17]
            0,                                         // [18]
            null, null, null, null, null, null, null, null, // [19-26]
            1,                                         // [27]
            null, null,                                // [28-29]
            [4],                                       // [30]
            null, null, null, null, null, null, null, null, null, null, // [31-40]
            [1],                                       // [41]
            null, null, null, null, null, null, null, null, null, null, null, // [42-52]
            0,                                         // [53]
            null,                                      // [54]
            [],                                        // [55]
            null, null, null,                           // [56-58]
            requestUuid,                               // [59] UUID
            null,                                      // [60]
            [],                                        // [61]
            null, null, null, null, null, null,         // [62-67]
            2,                                         // [68]
            null, null, null,                           // [69-71]
            2                                          // [72]
        ]);

        const outerPayload = JSON.stringify([null, innerPayload]);
        return `f.req=${encodeURIComponent(outerPayload)}&at=${encodeURIComponent(session?.atValue || '')}&`;
    }

    /** Parse StreamGenerate response — extract text and conversation IDs */
    _parseResponse(rawText) {
        const text = rawText.replace(")]}'\\n", '').replace(")]}'", '').trim();
        const lines = text.split('\n');
        let fullText = '';
        let conversationId = null;
        let responseId = null;
        let i = 0;

        while (i < lines.length) {
            const line = lines[i].trim();
            if (/^\d+$/.test(line)) { i++; continue; }

            if (line.startsWith('[[')) {
                try {
                    const data = JSON.parse(line);
                    if (data.length > 0 && data[0].length > 2) {
                        const innerJson = data[0][2];
                        if (typeof innerJson === 'string') {
                            const innerData = JSON.parse(innerJson);

                            // Get conversation/response IDs
                            if (innerData.length > 1 && innerData[1]) {
                                const ids = innerData[1];
                                if (Array.isArray(ids) && ids.length >= 2) {
                                    if (ids[0] && String(ids[0]).startsWith('c_')) conversationId = ids[0];
                                    if (ids[1] && String(ids[1]).startsWith('r_')) responseId = ids[1];
                                }
                            }

                            // Path 1: Standard [4][0][1][0]
                            if (innerData.length > 4 && innerData[4]) {
                                const responseChunks = innerData[4];
                                if (Array.isArray(responseChunks) && responseChunks.length > 0) {
                                    const chunk = responseChunks[0];
                                    if (Array.isArray(chunk) && chunk.length > 1) {
                                        const textArray = chunk[1];
                                        if (Array.isArray(textArray) && textArray.length > 0 && textArray[0]) {
                                            fullText = textArray[0];
                                        }
                                    }
                                }
                            }

                            // Path 2: Deep search
                            if (!fullText && innerData.length > 4 && innerData[4]) {
                                try {
                                    const chunks = innerData[4];
                                    for (let c = 0; c < chunks.length && !fullText; c++) {
                                        const candidate = chunks[c];
                                        if (Array.isArray(candidate)) {
                                            for (let d = 0; d < candidate.length && !fullText; d++) {
                                                if (Array.isArray(candidate[d]) && candidate[d].length > 0 &&
                                                    typeof candidate[d][0] === 'string' && candidate[d][0].length > 20) {
                                                    fullText = candidate[d][0];
                                                }
                                            }
                                        }
                                    }
                                } catch (e) { /* ignore */ }
                            }
                        }
                    }
                } catch (e) { /* parse error */ }
            }
            i++;
        }

        // Strip r_ prefix
        if (fullText && /^r_[a-zA-Z0-9_]+\s/.test(fullText)) {
            fullText = fullText.replace(/^r_[a-zA-Z0-9_]+\s/, '');
        }

        console.log(`[GeminiWeb] ✅ Parsed: ${fullText.length} chars, conv=${conversationId ? 'yes' : 'no'}`);
        return { text: fullText, conversationId, responseId };
    }

    _updateConversation(result) {
        if (result.conversationId) this._conversationId = result.conversationId;
        if (result.responseId) this._responseId = result.responseId;
    }

    /** Start new conversation (clear context) */
    resetConversation() {
        this._conversationId = null;
        this._responseId = null;
    }

    async isAvailable() {
        // Check in-memory session
        if (sessionManager.session?.isValid() && !sessionManager.session.isExpired()) {
            return true;
        }
        // Check storage for a saved session
        try {
            const result = await chrome.storage.local.get('wat_gemini_session');
            if (result.wat_gemini_session?.blValue) return true;
        } catch (e) { /* ignore */ }
        // Check if user is logged into Google (has SAPISID cookie)
        try {
            const cookies = await chrome.cookies.getAll({ domain: '.google.com', name: 'SAPISID' });
            if (cookies.length > 0) return true;
        } catch (e) { /* ignore */ }
        return false;
    }

    getCapabilities() {
        return {
            provider: 'gemini-web', model: this.model,
            supportsStreaming: true, supportsTools: false, supportsVision: false,
            maxTokens: this.maxTokens, contextWindow: 1048576,
        };
    }

    getModels() { return AVAILABLE_MODELS; }

    async getStatus() {
        let available = false;
        let info = 'Not connected — login to gemini.google.com';

        // 1. Check in-memory session first (no side effects)
        if (sessionManager.session?.isValid() && !sessionManager.session.isExpired()) {
            available = true;
            const prefix = sessionManager.session.accountPrefix || 'default';
            info = `Connected (account: ${prefix}, BL: ${sessionManager.session.blValue?.substring(0, 25)}...)`;
        } else {
            // 2. Check storage without triggering extraction
            try {
                const result = await chrome.storage.local.get('wat_gemini_session');
                if (result.wat_gemini_session?.blValue) {
                    available = true;
                    info = 'Session cached — will auto-refresh on first prompt';
                }
            } catch (e) { /* ignore */ }

            // 3. If no session cached, check Google cookies to detect login
            if (!available) {
                try {
                    const cookies = await chrome.cookies.getAll({ domain: '.google.com', name: 'SAPISID' });
                    if (cookies.length > 0) {
                        available = true;
                        info = '🟢 Logged in — session will extract on first prompt';
                        // Proactively extract session in background
                        sessionManager.extractSession().then(() => {
                            console.log('[GeminiWeb] ✅ Proactive session extraction complete');
                        }).catch(e => {
                            console.warn('[GeminiWeb] ⚠️ Proactive extraction failed:', e.message);
                        });
                    }
                } catch (e) { /* ignore */ }
            }
        }
        return { provider: 'gemini-web', available, model: this.model, info };
    }
}
