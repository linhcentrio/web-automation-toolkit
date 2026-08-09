/**
 * Web Automation Toolkit — API Analyzer
 * ========================================
 * Extract, score, and analyze API endpoints from captured network traffic.
 * Adapted from vibeclaw_extension/tools/api-extractor.js.
 */

// Sensitive headers to strip
const SENSITIVE_HEADERS = new Set([
    'authorization', 'cookie', 'set-cookie', 'x-csrf-token',
    'x-xsrf-token', 'x-api-key', 'api-key', 'session-id',
    'x-session-id', 'x-auth-token'
]);

/**
 * Extract and analyze API endpoints from captured requests
 * @param {Array} requests - From NetworkInspector.getRequests()
 * @returns {Array} Analyzed endpoints
 */
export function extractEndpoints(requests) {
    if (!requests?.length) return [];

    const endpointMap = new Map(); // normalized URL → endpoint data

    for (const req of requests) {
        if (!req.url || req.error) continue;

        const score = scoreRequest(req);
        if (score < 1) continue;

        const normalized = normalizeUrl(req.url);
        const existing = endpointMap.get(normalized);

        if (existing) {
            existing.callCount++;
            existing.methods.add(req.method);
            if (req.status) existing.statusCodes.add(req.status);
            existing.totalDuration += req.duration || 0;
        } else {
            endpointMap.set(normalized, {
                url: req.url,
                urlTemplate: templatizeUrl(req.url),
                normalized,
                methods: new Set([req.method]),
                statusCodes: new Set(req.status ? [req.status] : []),
                contentType: req.contentType || '',
                requestHeaders: sanitizeHeaders(req.requestHeaders),
                responseHeaders: sanitizeHeaders(req.responseHeaders),
                hasRequestBody: !!req.requestBody,
                requestBodySample: req.requestBody?.substring(0, 500) || null,
                score,
                callCount: 1,
                totalDuration: req.duration || 0,
                domain: getDomain(req.url),
                tabId: req.tabId
            });
        }
    }

    // Convert and sort by score
    return Array.from(endpointMap.values())
        .map(ep => ({
            ...ep,
            methods: [...ep.methods],
            statusCodes: [...ep.statusCodes],
            avgDuration: ep.callCount > 0 ? Math.round(ep.totalDuration / ep.callCount) : 0
        }))
        .sort((a, b) => b.score - a.score);
}

/**
 * Score a request for API relevance (0-10)
 */
export function scoreRequest(req) {
    let score = 0;

    // Method scoring
    if (req.method === 'POST') score += 3;
    else if (req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE') score += 3;
    else if (req.method === 'GET') score += 1;

    // Content type scoring
    const ct = (req.contentType || '').toLowerCase();
    if (ct.includes('json')) score += 3;
    else if (ct.includes('xml') || ct.includes('graphql')) score += 2;
    else if (ct.includes('form-urlencoded')) score += 1;

    // URL pattern scoring
    const url = req.url.toLowerCase();
    if (url.includes('/api/')) score += 2;
    if (url.includes('/graphql')) score += 2;
    if (url.includes('/v1/') || url.includes('/v2/') || url.includes('/v3/')) score += 1;
    if (url.includes('/rest/')) score += 1;

    // Has request body
    if (req.requestBody) score += 1;

    // Status code
    if (req.status >= 200 && req.status < 300) score += 1;
    if (req.status >= 400) score += 0.5; // Still interesting

    return Math.min(score, 10);
}

/**
 * Normalize URL for deduplication
 */
function normalizeUrl(url) {
    try {
        const parsed = new URL(url);
        // Remove query params for grouping
        return `${parsed.origin}${templatizeUrl(parsed.pathname)}`;
    } catch {
        return url;
    }
}

/**
 * Convert URL path to template (replace IDs with placeholders)
 */
export function templatizeUrl(urlOrPath) {
    return urlOrPath
        // UUIDs
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '{uuid}')
        // Numeric IDs
        .replace(/\/\d{2,}\b/g, '/{id}')
        // MongoDB ObjectIds
        .replace(/[0-9a-f]{24}/gi, '{objectId}')
        // Base64-ish tokens
        .replace(/\/[A-Za-z0-9_-]{20,}/g, '/{token}');
}

/**
 * Remove sensitive headers
 */
export function sanitizeHeaders(headers) {
    if (!headers) return {};
    const clean = {};
    for (const [key, value] of Object.entries(headers)) {
        if (!SENSITIVE_HEADERS.has(key.toLowerCase())) {
            clean[key] = value;
        } else {
            clean[key] = '[REDACTED]';
        }
    }
    return clean;
}

/**
 * Extract domain from URL
 */
function getDomain(url) {
    try {
        return new URL(url).hostname;
    } catch {
        return '';
    }
}

/**
 * Group endpoints by domain
 */
export function groupByDomain(endpoints) {
    const groups = {};
    for (const ep of endpoints) {
        const domain = ep.domain || 'unknown';
        if (!groups[domain]) groups[domain] = [];
        groups[domain].push(ep);
    }
    return groups;
}

/**
 * Generate summary statistics
 */
export function getTrafficSummary(requests) {
    if (!requests?.length) return { total: 0 };

    const methods = {};
    const domains = {};
    const statusGroups = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
    let totalDuration = 0;
    let totalSize = 0;

    for (const req of requests) {
        // Methods
        methods[req.method] = (methods[req.method] || 0) + 1;

        // Domains
        const domain = getDomain(req.url);
        domains[domain] = (domains[domain] || 0) + 1;

        // Status groups
        const group = `${Math.floor(req.status / 100)}xx`;
        if (statusGroups[group] !== undefined) statusGroups[group]++;

        totalDuration += req.duration || 0;
        totalSize += req.responseSize || 0;
    }

    return {
        total: requests.length,
        methods,
        domains,
        statusGroups,
        avgDuration: Math.round(totalDuration / requests.length),
        totalSize,
        errorRate: ((statusGroups['4xx'] + statusGroups['5xx']) / requests.length * 100).toFixed(1) + '%'
    };
}
