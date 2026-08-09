/**
 * Web Automation Toolkit — API Executor
 * ==========================================
 * Executes API skills directly via fetch() from the service worker.
 * Handles parameter injection, auth (cookies), response parsing,
 * and error detection.
 */

// ============================================================================
// MAIN EXECUTOR
// ============================================================================

/**
 * Execute an API skill with given parameters.
 * @param {Object} skill - API skill descriptor from api-skill-extractor
 * @param {Object} params - User-provided parameters to fill templates
 * @param {Object} options - { cookies, timeout, raw }
 * @returns {Promise<Object>} { success, data, status, headers, error, timing }
 */
export async function executeSkill(skill, params = {}, options = {}) {
    const startTime = Date.now();

    try {
        // 1. Build the request
        const request = buildRequest(skill, params, options);

        // 2. Execute fetch
        const controller = new AbortController();
        const timeout = options.timeout || 30000;
        const timer = setTimeout(() => controller.abort(), timeout);

        const response = await fetch(request.url, {
            method: request.method,
            headers: request.headers,
            body: request.body,
            signal: controller.signal,
            credentials: 'omit', // Service worker doesn't send cookies; we inject them manually
        });

        clearTimeout(timer);

        // 3. Parse response
        const contentType = response.headers.get('content-type') || '';
        let data;

        if (contentType.includes('application/json') || contentType.includes('+json')) {
            const text = await response.text();
            try {
                data = JSON.parse(text);
            } catch {
                data = text;
            }
        } else {
            data = await response.text();
        }

        // 4. Check for errors
        const timing = Date.now() - startTime;

        if (!response.ok) {
            return {
                success: false,
                status: response.status,
                error: classifyError(response.status, data),
                data: options.raw ? data : undefined,
                timing,
            };
        }

        // 5. Extract/project data if schema hints available
        let extracted = data;
        if (skill.response_schema && !options.raw) {
            extracted = projectData(data, skill.response_schema);
        }

        return {
            success: true,
            status: response.status,
            data: extracted,
            rawData: options.raw ? data : undefined,
            timing,
            headers: extractResponseHeaders(response),
        };

    } catch (error) {
        return {
            success: false,
            error: error.name === 'AbortError'
                ? 'Request timed out'
                : `Fetch failed: ${error.message}`,
            timing: Date.now() - startTime,
        };
    }
}

/**
 * Execute an API skill from the active page context.
 * Useful for protected sites where service worker fetches trigger anti-bot challenges.
 */
export async function executeSkillInTab(tabId, skill, params = {}, options = {}) {
    const startTime = Date.now();

    try {
        const request = buildRequest(skill, params, {
            ...options,
            cookies: [],
        });
        const result = await executeRequestInTab(tabId, request, options);

        if (!result.success) {
            return {
                ...result,
                error: classifyError(result.status || 0, result.data || result.error),
                timing: result.timing ?? (Date.now() - startTime),
            };
        }

        let extracted = result.data;
        if (skill.response_schema && !options.raw) {
            extracted = projectData(result.data, skill.response_schema);
        }

        return {
            success: true,
            status: result.status,
            data: extracted,
            rawData: options.raw ? result.data : undefined,
            timing: result.timing ?? (Date.now() - startTime),
            headers: result.headers || {},
        };
    } catch (error) {
        return {
            success: false,
            error: `Tab execution failed: ${error.message}`,
            timing: Date.now() - startTime,
        };
    }
}

// ============================================================================
// REQUEST BUILDER
// ============================================================================

/**
 * Build a complete fetch request from a skill + params.
 */
export function buildRequest(skill, params = {}, options = {}) {
    // 1. Interpolate URL template
    let url = interpolateTemplate(skill.url_template, params);

    // Fill any remaining query param defaults
    if (skill.query_params) {
        try {
            const parsed = new URL(url);
            for (const [key, defaultValue] of Object.entries(skill.query_params)) {
                if (!parsed.searchParams.has(key)) {
                    parsed.searchParams.set(key, params[key] || defaultValue);
                }
            }
            url = parsed.toString();
        } catch { /* invalid URL, use as-is */ }
    }

    // 2. Build headers
    const headers = {};
    if (skill.headers_template) {
        for (const [key, value] of Object.entries(skill.headers_template)) {
            if (value === '{AUTH}') {
                // Auth placeholder — inject from options
                if (options.authHeaders?.[key]) {
                    headers[key] = options.authHeaders[key];
                }
            } else {
                headers[key] = interpolateTemplate(value, params);
            }
        }
    }

    // Always inject captured auth headers (override template values)
    if (options.authHeaders) {
        for (const [key, value] of Object.entries(options.authHeaders)) {
            headers[key] = value;
        }
    }

    // Inject cookies if provided
    if (options.cookies && options.cookies.length > 0) {
        headers['cookie'] = options.cookies
            .map(c => `${c.name}=${c.value}`)
            .join('; ');
    }

    // Ensure content-type for POST/PUT
    if (['POST', 'PUT', 'PATCH'].includes(skill.method) && !headers['content-type']) {
        headers['content-type'] = 'application/json';
    }

    // 3. Build body
    let body = null;
    if (skill.body_template && ['POST', 'PUT', 'PATCH'].includes(skill.method)) {
        if (typeof skill.body_template === 'string') {
            body = interpolateTemplate(skill.body_template, params);
        } else {
            const filled = interpolateObjectTemplate(skill.body_template, {
                ...skill.body_params,
                ...params,
            });
            body = JSON.stringify(filled);
        }
    }

    return { url, method: skill.method, headers, body };
}

/**
 * Execute an already-built request inside the tab's main world.
 */
export async function executeRequestInTab(tabId, request, options = {}) {
    const sanitizedRequest = {
        url: request.url,
        method: request.method,
        body: request.body,
        headers: sanitizeHeadersForPageFetch(request.headers || {}),
    };

    const [execution] = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        args: [sanitizedRequest, { timeout: options.timeout || 30000 }],
        func: async (req, execOptions) => {
            const start = Date.now();
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), execOptions.timeout || 30000);

            try {
                const response = await fetch(req.url, {
                    method: req.method,
                    headers: req.headers,
                    body: req.body,
                    credentials: 'include',
                    signal: controller.signal,
                });

                clearTimeout(timer);

                const contentType = response.headers.get('content-type') || '';
                const text = await response.text();
                let data = text;
                if (contentType.includes('application/json') || contentType.includes('+json')) {
                    try {
                        data = JSON.parse(text);
                    } catch {
                        data = text;
                    }
                }

                const headers = {};
                for (const [key, value] of response.headers.entries()) {
                    if (['content-type', 'x-ratelimit-remaining', 'x-ratelimit-reset', 'retry-after', 'location'].includes(key.toLowerCase())) {
                        headers[key] = value;
                    }
                }

                return {
                    success: response.ok,
                    status: response.status,
                    data,
                    timing: Date.now() - start,
                    headers,
                };
            } catch (error) {
                clearTimeout(timer);
                return {
                    success: false,
                    status: 0,
                    error: error.name === 'AbortError' ? 'Request timed out' : `Page fetch failed: ${error.message}`,
                    timing: Date.now() - start,
                };
            }
        },
    });

    return execution?.result || {
        success: false,
        status: 0,
        error: 'No result returned from tab execution',
        timing: 0,
    };
}

// ============================================================================
// TEMPLATE INTERPOLATION
// ============================================================================

/**
 * Replace {param} placeholders in a string.
 */
function interpolateTemplate(template, params) {
    if (typeof template !== 'string') return template;
    return template.replace(/\{([^}]+)\}/g, (match, key) => {
        return params[key] !== undefined ? encodeURIComponent(String(params[key])) : match;
    });
}

/**
 * Deep-interpolate {param} placeholders in an object.
 */
function interpolateObjectTemplate(template, params) {
    if (typeof template === 'string') {
        return template.replace(/\{([^}]+)\}/g, (match, key) => {
            return params[key] !== undefined ? String(params[key]) : match;
        });
    }

    if (Array.isArray(template)) {
        return template.map(item => interpolateObjectTemplate(item, params));
    }

    if (template && typeof template === 'object') {
        const result = {};
        for (const [key, value] of Object.entries(template)) {
            result[key] = interpolateObjectTemplate(value, params);
        }
        return result;
    }

    return template;
}

// ============================================================================
// RESPONSE PROJECTION
// ============================================================================

/**
 * Extract relevant data from response using schema hints.
 */
function projectData(data, schema) {
    if (!schema || !data) return data;

    // If response is wrapper object with a data array, unwrap it
    if (schema.type === 'object' && typeof data === 'object' && !Array.isArray(data)) {
        // Look for the most likely data field
        const dataKeys = ['data', 'results', 'items', 'records', 'entries', 'list', 'hits', 'rows'];
        for (const key of dataKeys) {
            if (Array.isArray(data[key])) {
                return data[key];
            }
        }
    }

    return data;
}

// ============================================================================
// ERROR CLASSIFICATION
// ============================================================================

function classifyError(status, data) {
    const detail = typeof data === 'object' && data
        ? (data.error || data.message || data.detail || JSON.stringify(data).substring(0, 200))
        : String(data || '').substring(0, 200);

    switch (status) {
        case 401:
            return `AUTH_EXPIRED: Authentication required or session expired. Need to re-capture cookies.${detail ? ` Details: ${detail}` : ''}`;
        case 403:
            return `FORBIDDEN: Access denied. May need different permissions or CSRF token.${detail ? ` Details: ${detail}` : ''}`;
        case 404:
            return 'NOT_FOUND: Endpoint no longer exists or URL template is incorrect.';
        case 429:
            return 'RATE_LIMITED: Too many requests. Try again later.';
        case 500:
        case 502:
        case 503:
            return `SERVER_ERROR (${status}): Server-side issue. Retry may help.`;
        default:
            if (status >= 400 && status < 500) {
                const msg = typeof data === 'object' && data
                    ? (data.error || data.message || data.detail || JSON.stringify(data).substring(0, 200))
                    : String(data).substring(0, 200);
                return `CLIENT_ERROR (${status}): ${msg}`;
            }
            return `HTTP_ERROR (${status})`;
    }
}

// ============================================================================
// AUTH HELPERS
// ============================================================================

/**
 * Get cookies for a skill's target domain using chrome.cookies API.
 * Must be called from background/service worker context.
 * @param {Object} skill - API skill
 * @returns {Promise<Array>} cookies
 */
export async function getSkillCookies(skill) {
    try {
        const url = skill.url_template.replace(/\{[^}]+\}/g, 'placeholder');
        const parsed = new URL(url);
        const cookies = await chrome.cookies.getAll({ domain: parsed.hostname });
        return cookies.map(c => ({ name: c.name, value: c.value, domain: c.domain }));
    } catch {
        return [];
    }
}

/**
 * Extract auth headers from captured request headers.
 * @param {Object} capturedHeaders - Original request headers
 * @returns {Object} Auth headers only
 */
export function extractAuthHeaders(capturedHeaders) {
    const auth = {};
    const authKeys = ['authorization', 'x-csrf-token', 'x-auth-token', 'x-api-key', 'cookie'];
    for (const [key, value] of Object.entries(capturedHeaders)) {
        if (authKeys.includes(key.toLowerCase())) {
            auth[key] = value;
        }
    }
    return auth;
}

function sanitizeHeadersForPageFetch(headers) {
    const sanitized = {};
    for (const [key, value] of Object.entries(headers || {})) {
        const lower = key.toLowerCase();
        if (lower === 'cookie' || lower === 'host' || lower === 'origin' || lower === 'referer' ||
            lower === 'content-length' || lower === 'user-agent' || lower === 'accept-encoding' ||
            lower.startsWith('sec-') || lower.startsWith('proxy-')) {
            continue;
        }
        sanitized[key] = value;
    }
    return sanitized;
}

// ============================================================================
// BATCH EXECUTION
// ============================================================================

/**
 * Execute multiple skills in sequence.
 * @param {Array} steps - [{ skill, params }]
 * @param {Object} options - Shared options
 * @returns {Promise<Array>} Results for each step
 */
export async function executeBatch(steps, options = {}) {
    const results = [];
    const context = {}; // For passing data between steps

    for (const step of steps) {
        // Merge context from previous steps into params
        const mergedParams = { ...context, ...step.params };
        const result = await executeSkill(step.skill, mergedParams, options);
        results.push(result);

        // Extract useful values for next steps
        if (result.success && result.data && typeof result.data === 'object') {
            if (Array.isArray(result.data) && result.data.length > 0) {
                // Take first item's ID-like fields
                const first = result.data[0];
                for (const [k, v] of Object.entries(first)) {
                    if (/id$/i.test(k)) context[k] = v;
                }
            } else {
                for (const [k, v] of Object.entries(result.data)) {
                    if (/id$/i.test(k) || k === 'token' || k === 'key') {
                        context[k] = v;
                    }
                }
            }
        }

        // Stop on error unless configured otherwise
        if (!result.success && !options.continueOnError) break;
    }

    return results;
}

// ============================================================================
// UTILITIES
// ============================================================================

function extractResponseHeaders(response) {
    const headers = {};
    for (const [key, value] of response.headers) {
        if (['content-type', 'x-ratelimit-remaining', 'x-ratelimit-reset',
             'retry-after', 'location'].includes(key.toLowerCase())) {
            headers[key] = value;
        }
    }
    return headers;
}
