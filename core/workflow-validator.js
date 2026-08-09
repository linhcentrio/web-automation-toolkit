/**
 * Workflow validation and selector quality scoring.
 */

const UI_ACTION_TYPES = new Set(['click', 'input', 'select', 'toggle', 'keypress']);
const SUPPORTED_ACTION_TYPES = new Set(['navigate', 'api_call', 'click', 'input', 'select', 'toggle', 'scroll', 'keypress']);
const KNOWN_OUTPUT_KEYS = new Set([
    'id', 'postId', 'post_id', 'conversationId', 'conversation_id', 'threadId', 'thread_id',
    'itemId', 'item_id', 'slug', 'token', 'accessToken', 'access_token', 'url', 'shareUrl', 'share_url'
]);

export function validateWorkflowDefinition(workflow, options = {}) {
    const actions = Array.isArray(workflow?.actions) ? workflow.actions : [];
    const liveSelectorChecks = options.liveSelectorChecks || {};
    const actionResults = [];
    const producedKeys = new Set(KNOWN_OUTPUT_KEYS);
    let blockingIssues = 0;
    let warningCount = 0;
    let selectorScoreTotal = 0;
    let selectorScoreCount = 0;

    actions.forEach((action, index) => {
        const result = {
            index,
            step: index + 1,
            type: action?.type || 'unknown',
            errors: [],
            warnings: [],
            selectorQuality: null,
            placeholders: [],
            liveMatch: liveSelectorChecks[index] || null,
        };

        if (!SUPPORTED_ACTION_TYPES.has(result.type)) {
            result.errors.push(`Unsupported action type: ${result.type}`);
        }

        switch (result.type) {
            case 'navigate': {
                if (!action.url || !isLikelyUrlOrTemplate(action.url)) {
                    result.errors.push('Navigate action is missing a valid URL');
                }
                result.placeholders = extractTemplateKeys(action.url);
                break;
            }

            case 'api_call': {
                if (!action.skill && !action.skill_id) {
                    result.errors.push('API action is missing skill reference');
                }
                if (action.skill && !action.skill.url_template) {
                    result.errors.push('API action skill is incomplete');
                }
                result.placeholders = extractTemplateKeys(action.params || {});
                for (const key of result.placeholders) {
                    if (!producedKeys.has(key)) {
                        result.warnings.push(`Placeholder {${key}} is not guaranteed by previous steps`);
                    }
                }
                if (action.skill?.auth_required) {
                    result.warnings.push('Requires an active authenticated browser session');
                }
                collectProducedKeys(action.skill, producedKeys);
                break;
            }

            case 'scroll': {
                if (typeof action.scrollY !== 'number') {
                    result.warnings.push('Scroll action is missing an explicit scrollY value');
                }
                break;
            }

            default: {
                if (UI_ACTION_TYPES.has(result.type)) {
                    if (!action.selectors) {
                        result.errors.push('UI action is missing selectors');
                    } else {
                        result.selectorQuality = scoreSelectorStability(action.selectors);
                        selectorScoreTotal += result.selectorQuality.score;
                        selectorScoreCount++;

                        if (result.selectorQuality.score < 15) {
                            result.errors.push('Selector is too brittle to replay reliably');
                        } else if (result.selectorQuality.score < 45) {
                            result.warnings.push('Selector is fragile and may break after minor UI changes');
                        }

                        if (result.liveMatch && result.liveMatch.found === false) {
                            result.warnings.push('Selector does not match any element on the current page');
                        }
                    }
                }
                break;
            }
        }

        if (result.liveMatch?.found && result.liveMatch?.matchedBy) {
            result.warnings = result.warnings.filter(msg => msg !== 'Selector does not match any element on the current page');
        }

        blockingIssues += result.errors.length;
        warningCount += result.warnings.length;
        actionResults.push(result);
    });

    const averageSelectorScore = selectorScoreCount > 0
        ? Math.round(selectorScoreTotal / selectorScoreCount)
        : 100;
    const reliabilityScore = clamp(
        Math.round((averageSelectorScore * 0.45) + ((actions.length > 0 ? 100 : 0) * 0.2) - (blockingIssues * 18) - (warningCount * 4)),
        0,
        100
    );

    return {
        valid: blockingIssues === 0,
        status: blockingIssues > 0 ? 'invalid' : (warningCount > 0 ? 'warning' : 'healthy'),
        blockingIssues,
        warningCount,
        actionCount: actions.length,
        averageSelectorScore,
        reliabilityScore,
        actions: actionResults,
        generatedAt: Date.now(),
    };
}

export function scoreSelectorStability(selectors = {}) {
    const strengths = [];
    const risks = [];
    let score = 8;
    let primary = '';

    if (selectors.testId) {
        score += 42;
        strengths.push('data-testid');
        primary ||= 'testId';
    }
    if (selectors.id) {
        score += 34;
        strengths.push('id');
        primary ||= 'id';
        if (looksDynamic(selectors.id)) {
            score -= 10;
            risks.push('id looks dynamic');
        }
    }
    if (selectors.aria) {
        score += 24;
        strengths.push('aria-label');
        primary ||= 'aria';
    }
    if (selectors.name) {
        score += 18;
        strengths.push('name');
        primary ||= 'name';
    }
    if (selectors.text) {
        score += 12;
        strengths.push('visible text');
        primary ||= primary || 'text';
        if (String(selectors.text).length > 40) {
            score -= 4;
            risks.push('text selector is long');
        }
    }
    if (selectors.css) {
        score += 10;
        primary ||= primary || 'css';
        const css = String(selectors.css);
        if (/nth-child\(/i.test(css)) {
            score -= 24;
            risks.push('css uses nth-child');
        }
        if (css.split('>').length > 4) {
            score -= 12;
            risks.push('css path is deep');
        }
        if (css.length > 140) {
            score -= 10;
            risks.push('css selector is long');
        }
    }
    if (selectors.xpath) {
        primary ||= primary || 'xpath';
        score += 2;
        const xpath = String(selectors.xpath);
        risks.push('xpath fallback');
        if (/^\/html/i.test(xpath)) {
            score -= 25;
            risks.push('absolute xpath');
        }
        if (xpath.split('/').length > 8) {
            score -= 10;
            risks.push('xpath is deep');
        }
    }
    if (selectors.shadow) {
        score += 6;
        strengths.push('shadow path');
    }

    score = clamp(score, 0, 100);

    return {
        score,
        primary,
        strengths,
        risks,
        tier: score >= 75 ? 'stable' : score >= 50 ? 'fair' : score >= 25 ? 'fragile' : 'brittle',
    };
}

function collectProducedKeys(skill, target) {
    if (!skill) return;
    for (const key of inferOutputKeys(skill.response_schema)) {
        target.add(key);
        target.add(toCamelCase(key));
    }
}

function inferOutputKeys(schema, depth = 0) {
    if (!schema || depth > 4) return [];
    const keys = new Set();

    if (schema.properties && typeof schema.properties === 'object') {
        for (const [key, value] of Object.entries(schema.properties)) {
            keys.add(key);
            inferOutputKeys(value, depth + 1).forEach(child => keys.add(child));
        }
    }

    if (schema.items) {
        inferOutputKeys(schema.items, depth + 1).forEach(child => keys.add(child));
    }

    return Array.from(keys);
}

function extractTemplateKeys(value) {
    const keys = new Set();
    walkTemplate(value, keys);
    return Array.from(keys);
}

function walkTemplate(value, keys) {
    if (typeof value === 'string') {
        const matches = value.match(/\{([^}]+)\}/g) || [];
        for (const match of matches) {
            keys.add(match.slice(1, -1));
        }
        return;
    }
    if (Array.isArray(value)) {
        value.forEach(item => walkTemplate(item, keys));
        return;
    }
    if (value && typeof value === 'object') {
        Object.values(value).forEach(item => walkTemplate(item, keys));
    }
}

function isLikelyUrlOrTemplate(url) {
    if (typeof url !== 'string' || !url.trim()) return false;
    if (url.includes('{') && url.includes('}')) return true;
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

function looksDynamic(value) {
    return /(ember|react|chakra|mui|css-|sc-|jsx-|:\d|\d{4,})/i.test(String(value));
}

function toCamelCase(value) {
    return String(value).replace(/[_-]([a-z])/g, (_, char) => char.toUpperCase());
}

function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}
