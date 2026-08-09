/**
 * Web Automation Toolkit — Network Inspector
 * =============================================
 * Capture XHR/Fetch network requests via chrome.webRequest API.
 * Filters noise (analytics, fonts, images), captures request bodies.
 * Adapted from vibeclaw_extension/tools/network-capture.js.
 */

// Noise domains to filter out
const NOISE_DOMAINS = new Set([
    'google-analytics.com', 'googletagmanager.com', 'doubleclick.net',
    'facebook.net', 'fbcdn.net', 'analytics.', 'hotjar.com',
    'sentry.io', 'newrelic.com', 'datadoghq.com', 'segment.io',
    'amplitude.com', 'mixpanel.com', 'clarity.ms', 'cdn.jsdelivr.net',
    'fonts.googleapis.com', 'fonts.gstatic.com'
]);

// Static resource extensions to ignore
const STATIC_EXTENSIONS = new Set([
    '.js', '.css', '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp',
    '.ico', '.woff', '.woff2', '.ttf', '.eot', '.mp4', '.webm',
    '.mp3', '.ogg', '.pdf', '.map'
]);

// API-like content types
const API_CONTENT_TYPES = new Set([
    'application/json', 'application/xml', 'text/xml',
    'application/x-www-form-urlencoded', 'multipart/form-data',
    'text/plain', 'application/graphql', 'application/grpc-web'
]);

export class NetworkInspector {
    constructor() {
        this._requests = new Map(); // requestId → request data
        this._capturedRequests = []; // completed requests list
        this._isCapturing = false;
        this._listeners = new Set();
        this._requestBodies = new Map(); // requestId → body
        this._maxRequests = 500;
        this._filterMode = 'api'; // 'api' | 'all'

        // Store bound handlers so stop() can properly removeListener
        this._boundOnBeforeRequest = this._onBeforeRequest.bind(this);
        this._boundOnSendHeaders = this._onSendHeaders.bind(this);
        this._boundOnHeadersReceived = this._onHeadersReceived.bind(this);
        this._boundOnCompleted = this._onCompleted.bind(this);
        this._boundOnError = this._onError.bind(this);
    }

    /**
     * Start capturing network requests
     */
    start() {
        if (this._isCapturing) return;
        this._isCapturing = true;

        // Capture request headers + URL
        chrome.webRequest.onBeforeRequest.addListener(
            this._boundOnBeforeRequest,
            { urls: ['<all_urls>'] },
            ['requestBody']
        );

        // Capture request headers
        chrome.webRequest.onSendHeaders.addListener(
            this._boundOnSendHeaders,
            { urls: ['<all_urls>'] },
            ['requestHeaders']
        );

        // Capture response headers
        chrome.webRequest.onHeadersReceived.addListener(
            this._boundOnHeadersReceived,
            { urls: ['<all_urls>'] },
            ['responseHeaders']
        );

        // Request completed
        chrome.webRequest.onCompleted.addListener(
            this._boundOnCompleted,
            { urls: ['<all_urls>'] }
        );

        // Request failed
        chrome.webRequest.onErrorOccurred.addListener(
            this._boundOnError,
            { urls: ['<all_urls>'] }
        );

        console.log('[NetworkInspector] ▶️ Capture started');
    }

    /**
     * Stop capturing
     */
    stop() {
        if (!this._isCapturing) return;
        this._isCapturing = false;

        chrome.webRequest.onBeforeRequest.removeListener(this._boundOnBeforeRequest);
        chrome.webRequest.onSendHeaders.removeListener(this._boundOnSendHeaders);
        chrome.webRequest.onHeadersReceived.removeListener(this._boundOnHeadersReceived);
        chrome.webRequest.onCompleted.removeListener(this._boundOnCompleted);
        chrome.webRequest.onErrorOccurred.removeListener(this._boundOnError);

        console.log('[NetworkInspector] ⏹️ Capture stopped');
    }

    /**
     * Get all captured requests
     */
    getRequests() {
        return [...this._capturedRequests];
    }

    /**
     * Clear all captured data
     */
    clear() {
        this._requests.clear();
        this._capturedRequests = [];
        this._requestBodies.clear();
        this._emit('cleared');
    }

    /**
     * Set filter mode
     * @param {'api'|'all'} mode
     */
    setFilterMode(mode) {
        this._filterMode = mode;
    }

    get isCapturing() { return this._isCapturing; }
    get requestCount() { return this._capturedRequests.length; }

    // ==================== Event Handlers ====================

    _onBeforeRequest(details) {
        if (this._shouldFilter(details.url, details.type)) return;

        const request = {
            id: details.requestId,
            url: details.url,
            method: details.method,
            type: details.type,
            tabId: details.tabId,
            timestamp: details.timeStamp,
            startTime: Date.now(),
            requestHeaders: {},
            responseHeaders: {},
            status: 0,
            statusText: '',
            responseSize: 0,
            duration: 0,
            requestBody: null,
            error: null
        };

        // Capture request body
        if (details.requestBody) {
            if (details.requestBody.raw) {
                try {
                    const decoder = new TextDecoder();
                    const bodyParts = details.requestBody.raw.map(p =>
                        p.bytes ? decoder.decode(p.bytes) : ''
                    );
                    request.requestBody = bodyParts.join('');
                } catch (e) {
                    request.requestBody = '[binary data]';
                }
            } else if (details.requestBody.formData) {
                request.requestBody = JSON.stringify(details.requestBody.formData);
            }
        }

        this._requests.set(details.requestId, request);
    }

    _onSendHeaders(details) {
        const req = this._requests.get(details.requestId);
        if (!req) return;

        req.requestHeaders = {};
        if (details.requestHeaders) {
            for (const h of details.requestHeaders) {
                req.requestHeaders[h.name] = h.value;
            }
        }
    }

    _onHeadersReceived(details) {
        const req = this._requests.get(details.requestId);
        if (!req) return;

        req.status = details.statusCode;
        req.statusText = details.statusLine || '';
        req.responseHeaders = {};

        if (details.responseHeaders) {
            for (const h of details.responseHeaders) {
                req.responseHeaders[h.name.toLowerCase()] = h.value;
                if (h.name.toLowerCase() === 'content-length') {
                    req.responseSize = parseInt(h.value) || 0;
                }
                if (h.name.toLowerCase() === 'content-type') {
                    req.contentType = h.value;
                }
            }
        }
    }

    _onCompleted(details) {
        const req = this._requests.get(details.requestId);
        if (!req) return;

        req.duration = Date.now() - req.startTime;
        req.status = details.statusCode || req.status;
        this._requests.delete(details.requestId);

        // Enforce max requests
        if (this._capturedRequests.length >= this._maxRequests) {
            this._capturedRequests.shift();
        }

        this._capturedRequests.push(req);
        this._emit('request', req);
    }

    _onError(details) {
        const req = this._requests.get(details.requestId);
        if (!req) return;

        req.duration = Date.now() - req.startTime;
        req.error = details.error;
        this._requests.delete(details.requestId);

        this._capturedRequests.push(req);
        this._emit('request', req);
    }

    // ==================== Filtering ====================

    _shouldFilter(url, type) {
        // Always filter non-HTTP
        if (!url.startsWith('http')) return true;

        // Filter by type - only XHR/Fetch by default
        if (this._filterMode === 'api') {
            if (type !== 'xmlhttprequest' && type !== 'fetch' && type !== 'websocket') {
                return true;
            }
        }

        try {
            const parsed = new URL(url);

            // Filter noise domains
            for (const noise of NOISE_DOMAINS) {
                if (parsed.hostname.includes(noise)) return true;
            }

            // Filter static resources
            const ext = parsed.pathname.match(/\.[a-z0-9]+$/i)?.[0]?.toLowerCase();
            if (ext && STATIC_EXTENSIONS.has(ext)) return true;
        } catch (e) {
            return true;
        }

        return false;
    }

    // ==================== Event System ====================

    /**
     * Subscribe to events: 'request', 'cleared'
     */
    on(callback) {
        this._listeners.add(callback);
        return () => this._listeners.delete(callback);
    }

    _emit(event, data) {
        for (const cb of this._listeners) {
            try { cb(event, data); } catch (e) { /* ignore */ }
        }
    }
}

export const networkInspector = new NetworkInspector();
