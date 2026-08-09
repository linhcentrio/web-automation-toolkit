/**
 * Web Automation Toolkit — API Skill Extractor
 * ================================================
 * Reverse-engineers captured network traffic into callable
 * "API Skills" — structured descriptors with URL templates,
 * headers, body templates, and response schemas.
 *
 * Inspired by unbrowse's reverse-engineer module.
 */

// ============================================================================
// NOISE FILTERS
// ============================================================================

const SKIP_EXTENSIONS = /\.(js|mjs|css|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|map|webp|html|avif|mp4|mp3|pdf)([?#]|$)/i;
const SKIP_HOSTS = /(google-analytics\.com|doubleclick\.net|gstatic\.com|googletagmanager\.com|facebook\.net|hotjar\.com|sentry\.io|segment\.io|amplitude\.com|mixpanel\.com|clarity\.ms|cloudflareinsights\.com|datadoghq\.com|fullstory\.com|intercom\.io|crisp\.chat|drift\.com|hubspot\.com|optimizely\.com|^ads\.|^pixel\.|^beacon\.|^tracking\.|^telemetry\.|^cdn\.)/i;
const SKIP_PATHS = /\/_next\/static\/|\/_next\/image|\/static\/chunks\/|\/static\/media\/|\/cdn-cgi\/|\/sw\.js|\/favicon|\/robots\.txt|\/sitemap/i;
const SKIP_TELEMETRY = /\/(log|logging|telemetry|analytics|beacon|ping|heartbeat|metrics|collect|impression|track|event)(\/|$|\?)/i;

const SENSITIVE_HEADERS = new Set([
    'cookie', 'authorization', 'x-csrf-token', 'x-api-key',
    'x-auth-token', 'x-goog-api-key', 'set-cookie',
]);

const SAFE_HEADERS = new Set([
    'accept', 'accept-encoding', 'accept-language', 'cache-control',
    'content-type', 'origin', 'referer', 'user-agent', 'pragma',
    'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform',
    'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site',
    'x-requested-with', 'x-client-data',
]);

// ============================================================================
// MAIN EXTRACTOR
// ============================================================================

/**
 * Extract API skills from captured network requests.
 * @param {Array} requests - Raw captured requests from NetworkInspector
 * @param {Object} context - { url, domain, platform }
 * @returns {Array} Extracted API skills
 */
export function extractSkills(requests, context = {}) {
    if (!requests || requests.length === 0) return [];

    // 1. Filter and score
    const candidates = requests
        .filter(req => isApiCandidate(req))
        .map(req => ({ req, score: scoreRequest(req, context) }))
        .filter(({ score }) => score >= 2)
        .sort((a, b) => b.score - a.score);

    // 2. Deduplicate by method+normalized URL
    const seen = new Set();
    const skills = [];

    for (const { req } of candidates) {
        const key = normalizeEndpointKey(req);
        if (seen.has(key)) continue;
        seen.add(key);

        const skill = buildSkill(req, context);
        if (skill) skills.push(skill);
    }

    return skills;
}

// ============================================================================
// CANDIDATE FILTERING
// ============================================================================

function isApiCandidate(req) {
    const url = req.url || '';

    // Skip static resources
    if (SKIP_EXTENSIONS.test(url)) return false;

    // Skip tracking/analytics hosts
    try {
        const hostname = new URL(url).hostname;
        if (SKIP_HOSTS.test(hostname)) return false;
    } catch { return false; }

    // Skip telemetry paths
    if (SKIP_TELEMETRY.test(url)) return false;
    if (SKIP_PATHS.test(url)) return false;

    // Must be HTTP method
    const method = (req.method || 'GET').toUpperCase();
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return false;

    // Check content type (support both formats from NetworkInspector)
    const ct = req.contentType || req.responseHeaders?.['content-type'] || '';
    // Skip pure HTML pages (but allow JSON-returning endpoints)
    if (ct.includes('text/html') && !ct.includes('json') && !ct.includes('application/')) return false;

    // Must be XHR/Fetch type (not navigation, image, etc.)
    if (req.type && req.type !== 'xmlhttprequest' && req.type !== 'fetch') return false;

    return true;
}

// ============================================================================
// SCORING
// ============================================================================

function scoreRequest(req, context = {}) {
    let score = 0;
    const url = req.url || '';
    const ct = req.contentType || req.responseHeaders?.['content-type'] || '';

    // JSON response = highly likely API
    if (ct.includes('application/json') || ct.includes('+json')) score += 5;
    // Other API-like content types
    if (ct.includes('application/xml') || ct.includes('text/xml')) score += 3;
    if (ct.includes('application/x-protobuf') || ct.includes('grpc')) score += 3;
    // Even text/plain can be API for some services
    if (ct.includes('text/plain')) score += 1;

    // Has response body (if captured via CDP)
    if (req.responseBody) {
        try {
            const parsed = JSON.parse(req.responseBody);
            const bodyLen = req.responseBody.length;
            if (bodyLen > 200) score += 2;
            if (bodyLen > 2000) score += 2;
            if (Array.isArray(parsed) && parsed.length > 0) score += 3;
            if (typeof parsed === 'object' && Object.keys(parsed).length > 3) score += 2;
        } catch { /* not JSON */ }
    }

    // API-like URL patterns
    if (/\/api\//i.test(url)) score += 4;
    if (/graphql/i.test(url)) score += 4;
    if (/\/v[1-9]\//i.test(url)) score += 3;
    if (/\/rpc\//i.test(url)) score += 3;
    if (/batchexecute/i.test(url)) score += 3;
    if (/\/rest\//i.test(url)) score += 2;
    if (/\/_\/|\/$rpc/i.test(url)) score += 2;
    if (/\.json(\?|$)/i.test(url)) score += 2;

    // Same domain bonus (more likely to be the main app's API)
    if (context.domain) {
        try {
            const reqDomain = new URL(url).hostname;
            if (reqDomain === context.domain || reqDomain.endsWith('.' + context.domain)) {
                score += 3;
            } else if (reqDomain.includes(context.domain.split('.')[0])) {
                score += 1;
            }
        } catch { /* */ }
    }

    // POST/PUT usually more interesting for workflows
    const method = (req.method || 'GET').toUpperCase();
    if (method === 'POST') score += 2;
    if (method === 'PUT' || method === 'PATCH') score += 2;
    if (method === 'DELETE') score += 1;

    // Has request body (data-carrying)
    if (req.requestBody && req.requestBody !== '[binary data]') score += 3;

    // Has meaningful response size
    if (req.responseSize > 500) score += 1;
    if (req.responseSize > 5000) score += 2;

    // Successful response
    if (req.status >= 200 && req.status < 300) score += 1;

    // Penalize very long URLs (usually garbage)
    try { if (new URL(url).pathname.length > 200) score -= 3; } catch { }

    return score;
}

// ============================================================================
// SKILL BUILDER
// ============================================================================

let _skillCounter = 0;

function buildSkill(req, context = {}) {
    const url = req.url || '';
    const method = (req.method || 'GET').toUpperCase();

    try {
        const parsed = new URL(url);

        // Build URL template
        const urlTemplate = templatizeUrl(parsed);

        // Extract query params
        const queryParams = {};
        for (const [key, value] of parsed.searchParams) {
            queryParams[key] = value;
        }

        // Parse request body
        let bodyTemplate = null;
        let bodyParams = {};
        if (req.requestBody) {
            try {
                const body = JSON.parse(req.requestBody);
                const result = templatizeBody(body);
                bodyTemplate = result.template;
                bodyParams = result.params;
            } catch {
                bodyTemplate = req.requestBody;
            }
        }

        // Parse response schema
        let responseSchema = null;
        let responseSample = null;
        if (req.responseBody) {
            try {
                responseSample = JSON.parse(req.responseBody);
                responseSchema = inferSchema(responseSample);
            } catch { /* not JSON */ }
        }

        // Sanitize headers
        const headersTemplate = sanitizeHeaders(req.requestHeaders || {});

        // Auto-generate name and description
        const name = inferSkillName(parsed, method, responseSample);
        const description = inferDescription(parsed, method, queryParams, bodyParams, responseSample);

        // Detect auth
        const authRequired = detectAuthRequired(req);

        _skillCounter++;
        return {
            id: `skill-${Date.now()}-${_skillCounter}`,
            name,
            description,
            method,
            url_template: urlTemplate,
            headers_template: headersTemplate,
            query_params: Object.keys(queryParams).length > 0 ? queryParams : undefined,
            body_template: bodyTemplate,
            body_params: Object.keys(bodyParams).length > 0 ? bodyParams : undefined,
            response_schema: responseSchema,
            response_sample: responseSample ? compactSample(responseSample) : undefined,
            auth_required: authRequired,
            platform: context.platform || undefined,
            source_url: context.url || undefined,
            status_code: req.status || req.statusCode || undefined,
            call_count: 1,
            created_at: Date.now(),
        };
    } catch (e) {
        console.warn('[WAT] Skill extraction failed:', e.message);
        return null;
    }
}

// ============================================================================
// URL TEMPLATIZATION
// ============================================================================

function templatizeUrl(parsed) {
    let pathname = parsed.pathname;

    // Replace UUID-like segments: /api/items/550e8400-e29b-41d4-a716-446655440000 → /api/items/{id}
    pathname = pathname.replace(
        /\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi,
        '/{id}'
    );

    // Replace numeric IDs: /api/users/12345 → /api/users/{id}
    pathname = pathname.replace(
        /\/(\d{3,})/g,
        '/{id}'
    );

    // Replace Base64-like tokens: /api/token/eyJhbGciOi... → /api/token/{token}
    pathname = pathname.replace(
        /\/([A-Za-z0-9+/=_-]{32,})/g,
        '/{token}'
    );

    // Build template with query placeholders
    const queryParts = [];
    for (const [key] of parsed.searchParams) {
        queryParts.push(`${encodeURIComponent(key)}={${key}}`);
    }

    const base = `${parsed.origin}${pathname}`;
    return queryParts.length > 0 ? `${base}?${queryParts.join('&')}` : base;
}

function normalizeEndpointKey(req) {
    try {
        const parsed = new URL(req.url);
        let pathname = parsed.pathname;
        // Collapse dynamic segments for dedup
        pathname = pathname.replace(/\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '/{id}');
        pathname = pathname.replace(/\/(\d{3,})/g, '/{id}');
        pathname = pathname.replace(/\/([A-Za-z0-9+/=_-]{32,})/g, '/{token}');
        return `${req.method}:${parsed.origin}${pathname}`;
    } catch {
        return `${req.method}:${req.url}`;
    }
}

// ============================================================================
// BODY TEMPLATIZATION
// ============================================================================

function templatizeBody(body, path = '', params = {}) {
    if (Array.isArray(body)) {
        return {
            template: body.map((item, i) => templatizeBody(item, `${path}[${i}]`, params).template),
            params,
        };
    }

    if (body && typeof body === 'object') {
        const template = {};
        for (const [key, value] of Object.entries(body)) {
            const fullPath = path ? `${path}.${key}` : key;
            if (shouldTemplatizeValue(key, value)) {
                const paramName = normalizeParamName(fullPath);
                template[key] = `{${paramName}}`;
                params[paramName] = value;
            } else if (typeof value === 'object' && value !== null) {
                const result = templatizeBody(value, fullPath, params);
                template[key] = result.template;
            } else {
                template[key] = value;
            }
        }
        return { template, params };
    }

    return { template: body, params };
}

function shouldTemplatizeValue(key, value) {
    if (value === null || value === undefined) return false;
    if (typeof value === 'boolean') return false;

    const keyLower = key.toLowerCase();

    // Known dynamic fields
    if (/^(q|query|search|term|keyword|text|message|content|prompt|input|title|name|description|email|username|id|user_id|item_id|session_id)$/.test(keyLower)) {
        return true;
    }

    // Long strings (likely dynamic content)
    if (typeof value === 'string' && value.length > 50) return true;

    // Numeric IDs
    if (typeof value === 'number' && /id|count|offset|limit|page/.test(keyLower)) return true;

    return false;
}

function normalizeParamName(path) {
    return path
        .replace(/\[\d+\]/g, '')
        .replace(/\./g, '_')
        .replace(/[^a-zA-Z0-9_]/g, '')
        .toLowerCase() || 'value';
}

// ============================================================================
// HEADER SANITIZATION
// ============================================================================

function sanitizeHeaders(headers) {
    const sanitized = {};
    for (const [key, value] of Object.entries(headers)) {
        const lower = key.toLowerCase();
        if (SENSITIVE_HEADERS.has(lower)) {
            sanitized[key] = '{AUTH}'; // Mark as auth-needed
            continue;
        }
        // Skip ephemeral headers
        if (lower.startsWith('x-goog-auth') || lower.startsWith('x-amz-security')) continue;
        if (lower === 'content-length' || lower === 'host') continue;

        sanitized[key] = value;
    }
    return sanitized;
}

// ============================================================================
// SCHEMA INFERENCE
// ============================================================================

function inferSchema(sample, depth = 0) {
    if (depth > 4) return { type: 'unknown' };

    if (sample === null || sample === undefined) return { type: 'null' };
    if (typeof sample === 'string') return { type: 'string', example: sample.substring(0, 100) };
    if (typeof sample === 'number') return { type: 'number', example: sample };
    if (typeof sample === 'boolean') return { type: 'boolean' };

    if (Array.isArray(sample)) {
        const items = sample.length > 0 ? inferSchema(sample[0], depth + 1) : { type: 'unknown' };
        return { type: 'array', length: sample.length, items };
    }

    if (typeof sample === 'object') {
        const properties = {};
        const keys = Object.keys(sample).slice(0, 20); // Cap at 20 fields
        for (const key of keys) {
            properties[key] = inferSchema(sample[key], depth + 1);
        }
        return {
            type: 'object',
            fieldCount: Object.keys(sample).length,
            properties,
        };
    }

    return { type: typeof sample };
}

// ============================================================================
// AUTO-NAMING
// ============================================================================

function inferSkillName(parsed, method, response) {
    const segments = parsed.pathname.split('/').filter(Boolean);

    // Remove common prefixes
    const filtered = segments.filter(s => !['api', 'v1', 'v2', 'v3', 'rest', 'graphql'].includes(s.toLowerCase()));

    // Last meaningful segment
    const lastSegment = filtered[filtered.length - 1] || segments[segments.length - 1] || parsed.hostname;

    // Clean up
    const name = lastSegment
        .replace(/[_-]/g, ' ')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/\{[^}]+\}/g, '')
        .trim();

    const prefix = method === 'GET' ? 'Get' :
                   method === 'POST' ? 'Create' :
                   method === 'PUT' || method === 'PATCH' ? 'Update' :
                   method === 'DELETE' ? 'Delete' : '';

    const titleName = name.split(' ')
        .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
        .join(' ');

    return `${prefix} ${titleName}`.trim() || `${method} ${parsed.hostname}`;
}

function inferDescription(parsed, method, queryParams, bodyParams, response) {
    const action = method === 'GET' ? 'Fetches' :
                   method === 'POST' ? 'Sends' :
                   method === 'PUT' || method === 'PATCH' ? 'Updates' :
                   method === 'DELETE' ? 'Deletes' : 'Calls';

    const endpoint = parsed.pathname.split('/').filter(Boolean).slice(-2).join('/');

    const inputKeys = [
        ...Object.keys(queryParams || {}),
        ...Object.keys(bodyParams || {}),
    ].slice(0, 4);

    const responseFields = response && typeof response === 'object'
        ? Object.keys(Array.isArray(response) ? (response[0] || {}) : response).slice(0, 4)
        : [];

    let desc = `${action} ${endpoint || parsed.hostname}`;
    if (inputKeys.length > 0) desc += ` using ${inputKeys.join(', ')}`;
    if (responseFields.length > 0) desc += ` → returns ${responseFields.join(', ')}`;

    return desc;
}

// ============================================================================
// AUTH DETECTION
// ============================================================================

function detectAuthRequired(req) {
    const headers = req.requestHeaders || {};
    for (const key of Object.keys(headers)) {
        const lower = key.toLowerCase();
        if (lower === 'authorization' || lower === 'cookie' ||
            lower === 'x-csrf-token' || lower === 'x-auth-token') {
            return true;
        }
    }
    return false;
}

// ============================================================================
// UTILITIES
// ============================================================================

function compactSample(sample, depth = 0) {
    if (depth > 2) return typeof sample;

    if (Array.isArray(sample)) {
        return sample.slice(0, 2).map(item => compactSample(item, depth + 1));
    }

    if (sample && typeof sample === 'object') {
        const compact = {};
        const keys = Object.keys(sample).slice(0, 10);
        for (const key of keys) {
            compact[key] = compactSample(sample[key], depth + 1);
        }
        return compact;
    }

    if (typeof sample === 'string' && sample.length > 100) {
        return sample.substring(0, 97) + '...';
    }

    return sample;
}
