/**
 * Web Automation Toolkit — Platform Matcher
 * ============================================
 * Identify known platform API patterns (Twitter, YouTube, GitHub, etc).
 * Adapted from vibeclaw_extension/tools/intent-matcher.js.
 */

const PLATFORM_RESOLVERS = {
    'twitter.com': {
        name: 'Twitter/X',
        patterns: [
            { match: /\/i\/api\/graphql\/.*?\/(\w+)/i, type: 'graphql', extract: (m) => m[1] },
            { match: /\/i\/api\/2\/(.*)/i, type: 'rest_v2', extract: (m) => m[1] },
            { match: /\/1\.1\/(.*?)\.json/i, type: 'rest_v1', extract: (m) => m[1] }
        ]
    },
    'linkedin.com': {
        name: 'LinkedIn',
        patterns: [
            { match: /\/voyager\/api\/(.*)/i, type: 'voyager', extract: (m) => m[1] },
            { match: /\/li\/track/i, type: 'tracking', skip: true }
        ]
    },
    'reddit.com': {
        name: 'Reddit',
        patterns: [
            { match: /\/svc\/shreddit\/(.*)/i, type: 'shreddit', extract: (m) => m[1] },
            { match: /\/api\/v1\/(.*)/i, type: 'rest_v1', extract: (m) => m[1] }
        ]
    },
    'youtube.com': {
        name: 'YouTube',
        patterns: [
            { match: /\/youtubei\/v1\/(.*)/i, type: 'innertube', extract: (m) => m[1] },
            { match: /\/api\/stats/i, type: 'analytics', skip: true }
        ]
    },
    'github.com': {
        name: 'GitHub',
        patterns: [
            { match: /\/api\/graphql/i, type: 'graphql', extract: () => 'graphql' },
            { match: /\/api\/v3\/(.*)/i, type: 'rest_v3', extract: (m) => m[1] }
        ]
    },
    'facebook.com': {
        name: 'Facebook',
        patterns: [
            { match: /\/api\/graphql/i, type: 'graphql', extract: () => 'graphql' },
            { match: /\/ajax\/(.*)/i, type: 'ajax', extract: (m) => m[1] }
        ]
    },
    'instagram.com': {
        name: 'Instagram',
        patterns: [
            { match: /\/api\/v1\/(.*)/i, type: 'api_v1', extract: (m) => m[1] },
            { match: /\/graphql\/query/i, type: 'graphql', extract: () => 'graphql' }
        ]
    },
    'google.com': {
        name: 'Google',
        patterns: [
            { match: /\/\_\/BardChatUi/i, type: 'gemini', extract: () => 'gemini-chat' },
            { match: /\/v1beta\/models/i, type: 'gemini-api', extract: () => 'generate' }
        ]
    }
};

/**
 * Match a URL against known platform patterns
 */
export function matchPlatform(url) {
    try {
        const parsed = new URL(url);
        const domain = parsed.hostname.replace(/^www\./, '');

        for (const [domainKey, resolver] of Object.entries(PLATFORM_RESOLVERS)) {
            if (domain.includes(domainKey)) {
                for (const pattern of resolver.patterns) {
                    const match = parsed.pathname.match(pattern.match);
                    if (match) {
                        if (pattern.skip) return { platform: resolver.name, skip: true };
                        return {
                            platform: resolver.name,
                            type: pattern.type,
                            endpoint: pattern.extract(match),
                            originalUrl: url
                        };
                    }
                }
                return { platform: resolver.name, type: 'unknown', endpoint: parsed.pathname };
            }
        }
        return null;
    } catch {
        return null;
    }
}

/**
 * Enrich endpoints with platform context
 */
export function enrichEndpoints(endpoints) {
    return endpoints.map(ep => {
        const intent = matchPlatform(ep.url || ep.urlTemplate);
        if (intent && !intent.skip) {
            return { ...ep, platform: intent.platform, apiType: intent.type, normalized: intent.endpoint };
        }
        return ep;
    }).filter(ep => {
        const intent = matchPlatform(ep.url || ep.urlTemplate);
        return !intent?.skip;
    });
}

export function getSupportedPlatforms() {
    return Object.entries(PLATFORM_RESOLVERS).map(([domain, r]) => ({
        domain, name: r.name, patterns: r.patterns.length
    }));
}
