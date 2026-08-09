/**
 * Web Automation Toolkit — DOM Observer
 * ========================================
 * Always-on DOM intelligence collector.
 * Captures page structure, interactive elements, shadow DOM,
 * element positions, and mutation tracking.
 */

// ============================================================================
// PAGE STRUCTURE MAP
// ============================================================================

/**
 * Build a semantic page structure map.
 * Returns a compact tree of regions with their roles and interactive elements.
 */
export function buildPageMap() {
    const regions = [];

    // Detect main content regions
    const regionSelectors = [
        { sel: 'header, [role="banner"]', role: 'header' },
        { sel: 'nav, [role="navigation"]', role: 'nav' },
        { sel: 'main, [role="main"]', role: 'main' },
        { sel: 'aside, [role="complementary"]', role: 'sidebar' },
        { sel: 'footer, [role="contentinfo"]', role: 'footer' },
        { sel: 'form', role: 'form' },
        { sel: 'dialog, [role="dialog"]', role: 'dialog' },
        { sel: '[role="tablist"]', role: 'tablist' },
        { sel: '[role="menu"]', role: 'menu' },
    ];

    for (const { sel, role } of regionSelectors) {
        const elements = querySelectorAllDeep(sel);
        for (const el of elements) {
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 && rect.height === 0) continue;
            regions.push({
                role,
                tag: el.tagName.toLowerCase(),
                id: el.id || undefined,
                class: el.className?.toString?.()?.split(/\s+/).slice(0, 3).join(' ') || undefined,
                rect: compactRect(rect),
                childCount: el.children.length,
                interactiveCount: el.querySelectorAll('button, a, input, select, textarea, [role="button"]').length,
            });
        }
    }

    return {
        url: location.href,
        title: document.title,
        viewport: { w: innerWidth, h: innerHeight },
        scrollHeight: document.documentElement.scrollHeight,
        regions,
        timestamp: Date.now(),
    };
}

// ============================================================================
// INTERACTIVE ELEMENT CATALOG
// ============================================================================

const INTERACTIVE_SELECTOR = [
    'a[href]', 'button', 'input', 'textarea', 'select',
    '[role="button"]', '[role="link"]', '[role="tab"]',
    '[role="menuitem"]', '[role="checkbox"]', '[role="radio"]',
    '[role="switch"]', '[role="slider"]', '[role="textbox"]',
    '[onclick]', '[contenteditable="true"]',
].join(', ');

/**
 * Catalog all interactive elements on the page (including shadow DOM).
 * @param {Object} options - { maxElements, visibleOnly }
 * @returns {Array} Element descriptors
 */
export function catalogInteractiveElements(options = {}) {
    const { maxElements = 200, visibleOnly = false } = options;
    const elements = querySelectorAllDeep(INTERACTIVE_SELECTOR);
    const catalog = [];

    for (const el of elements) {
        if (catalog.length >= maxElements) break;

        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        if (visibleOnly && (rect.bottom < 0 || rect.top > innerHeight)) continue;

        catalog.push({
            ref: `@e${catalog.length + 1}`,
            tag: el.tagName.toLowerCase(),
            type: el.type || el.getAttribute('role') || '',
            text: getElementText(el),
            placeholder: el.placeholder || undefined,
            value: el.type === 'password' ? '***' : (el.value || undefined),
            selectors: buildRobustSelectors(el),
            rect: compactRect(rect),
            visible: rect.top >= 0 && rect.top < innerHeight,
            enabled: !el.disabled,
            checked: el.checked ?? undefined,
            inShadow: isInShadowDOM(el),
            zIndex: getComputedZIndex(el),
        });
    }

    return catalog;
}

// ============================================================================
// FORM DETECTION
// ============================================================================

/**
 * Detect and describe all forms on the page.
 */
export function detectForms() {
    const forms = querySelectorAllDeep('form');
    return Array.from(forms).map((form, i) => {
        const fields = [];
        const inputs = form.querySelectorAll('input, textarea, select');

        for (const input of inputs) {
            const label = findLabelFor(input);
            fields.push({
                tag: input.tagName.toLowerCase(),
                type: input.type || 'text',
                name: input.name || undefined,
                id: input.id || undefined,
                label: label || undefined,
                placeholder: input.placeholder || undefined,
                required: input.required || false,
                selector: buildRobustSelectors(input).css,
            });
        }

        const submitBtn = form.querySelector('button[type="submit"], input[type="submit"], button:not([type])');

        return {
            ref: `@form${i + 1}`,
            action: form.action || undefined,
            method: (form.method || 'GET').toUpperCase(),
            selector: buildRobustSelectors(form).css,
            fields,
            submitSelector: submitBtn ? buildRobustSelectors(submitBtn).css : undefined,
            submitText: submitBtn ? getElementText(submitBtn) : undefined,
        };
    });
}

// ============================================================================
// SHADOW DOM TRAVERSAL
// ============================================================================

/**
 * querySelectorAll that pierces open shadow DOMs.
 * @param {string} selector - CSS selector
 * @param {Element|Document} root - Starting node
 * @returns {Element[]}
 */
export function querySelectorAllDeep(selector, root = document) {
    const results = [];

    // Query in the current root
    try {
        results.push(...root.querySelectorAll(selector));
    } catch (e) { /* invalid selector in this context */ }

    // Recurse into shadow roots
    const allElements = root.querySelectorAll('*');
    for (const el of allElements) {
        if (el.shadowRoot) {
            results.push(...querySelectorAllDeep(selector, el.shadowRoot));
        }
    }

    return results;
}

/**
 * Check if an element is inside a shadow DOM.
 */
function isInShadowDOM(el) {
    let node = el;
    while (node) {
        if (node instanceof ShadowRoot) return true;
        node = node.parentNode;
    }
    return false;
}

/**
 * Build a piercing selector path for elements in shadow DOM.
 * Returns a chain: "host-selector >>> inner-selector"
 */
function buildShadowPath(el) {
    const parts = [];
    let current = el;

    while (current) {
        if (current instanceof ShadowRoot) {
            // We crossed a shadow boundary — record the host
            const host = current.host;
            parts.unshift({
                type: 'shadow',
                hostSelector: buildCssSelector(host, host.parentElement || document.body),
            });
            current = host.parentNode;
        } else if (current === document.body || current === document.documentElement) {
            break;
        } else {
            current = current.parentNode;
        }
    }

    if (parts.length === 0) return null;

    // Build chain: "host1 >>> host2 >>> target"
    const targetSelector = buildCssSelector(el, el.getRootNode());
    const chain = parts.map(p => p.hostSelector).join(' >>> ');
    return `${chain} >>> ${targetSelector}`;
}

// ============================================================================
// ROBUST SELECTOR GENERATION
// ============================================================================

/**
 * Generate multiple selector strategies for an element.
 * Priority: data-testid > id > aria-label > name > css > xpath > shadow
 */
export function buildRobustSelectors(el) {
    const selectors = {};

    // 1. data-testid (most stable)
    const testId = el.getAttribute('data-testid') || el.getAttribute('data-test-id') || el.getAttribute('data-test');
    if (testId) selectors.testId = `[data-testid="${testId}"]`;

    // 2. id
    if (el.id && !el.id.match(/^[\d:]|ember|react/i)) {
        selectors.id = `#${CSS.escape(el.id)}`;
    }

    // 3. aria-label
    const ariaLabel = el.getAttribute('aria-label');
    if (ariaLabel) selectors.aria = `[aria-label="${CSS.escape(ariaLabel)}"]`;

    // 4. name attribute
    if (el.name) selectors.name = `[name="${CSS.escape(el.name)}"]`;

    // 5. role + text combination
    const role = el.getAttribute('role');
    const text = getElementText(el);
    if (role && text) selectors.roleText = `[role="${role}"]`;

    // 6. CSS selector
    selectors.css = buildCssSelector(el, document.body);

    // 7. XPath
    selectors.xpath = buildXPath(el);

    // 8. Shadow DOM piercing path
    if (isInShadowDOM(el)) {
        const shadowPath = buildShadowPath(el);
        if (shadowPath) selectors.shadow = shadowPath;
    }

    // 9. Text content (for healing)
    if (text && el.children.length === 0) {
        selectors.text = text.substring(0, 50);
    }

    return selectors;
}

function buildCssSelector(el, stopAt) {
    const parts = [];
    let current = el;
    while (current && current !== stopAt && parts.length < 5) {
        let selector = current.tagName.toLowerCase();
        if (current.id && !current.id.match(/^[\d:]|ember|react/i)) {
            selector = `#${CSS.escape(current.id)}`;
            parts.unshift(selector);
            break;
        }
        if (current.className && typeof current.className === 'string') {
            const classes = current.className.trim().split(/\s+/)
                .filter(c => !c.match(/^(ng-|_|css-|sc-|emotion|jsx-|svelte-)/i))
                .slice(0, 2);
            if (classes.length > 0 && classes[0]) {
                selector += '.' + classes.map(c => CSS.escape(c)).join('.');
            }
        }
        const parent = current.parentElement;
        if (parent) {
            const siblings = Array.from(parent.children).filter(c => c.tagName === current.tagName);
            if (siblings.length > 1) {
                const idx = siblings.indexOf(current) + 1;
                selector += `:nth-child(${idx})`;
            }
        }
        parts.unshift(selector);
        current = current.parentElement;
    }
    return parts.join(' > ');
}

function buildXPath(el) {
    const parts = [];
    let current = el;
    while (current && current.nodeType === 1) {
        let idx = 1;
        let sibling = current.previousElementSibling;
        while (sibling) {
            if (sibling.tagName === current.tagName) idx++;
            sibling = sibling.previousElementSibling;
        }
        parts.unshift(`${current.tagName.toLowerCase()}[${idx}]`);
        current = current.parentElement;
    }
    return '/' + parts.join('/');
}

// ============================================================================
// MUTATION TRACKING
// ============================================================================

let _mutationObserver = null;
let _mutations = [];
const MAX_MUTATIONS = 100;

/**
 * Start tracking DOM mutations.
 * @param {Function} onChange - Callback(mutationSummary)
 */
export function startMutationTracking(onChange) {
    if (_mutationObserver) return;

    _mutationObserver = new MutationObserver((records) => {
        const summary = {
            timestamp: Date.now(),
            added: 0,
            removed: 0,
            changed: 0,
            interactiveAdded: 0,
        };

        for (const record of records) {
            if (record.type === 'childList') {
                summary.added += record.addedNodes.length;
                summary.removed += record.removedNodes.length;
                // Track interactive elements being added
                for (const node of record.addedNodes) {
                    if (node.nodeType === 1) {
                        try {
                            const interactives = node.querySelectorAll?.(INTERACTIVE_SELECTOR);
                            if (interactives) summary.interactiveAdded += interactives.length;
                            if (node.matches?.(INTERACTIVE_SELECTOR)) summary.interactiveAdded++;
                        } catch (e) { /* ignore */ }
                    }
                }
            } else if (record.type === 'attributes') {
                summary.changed++;
            }
        }

        // Only record significant mutations
        if (summary.added + summary.removed + summary.changed > 0) {
            _mutations.push(summary);
            if (_mutations.length > MAX_MUTATIONS) _mutations.shift();
            onChange?.(summary);
        }
    });

    _mutationObserver.observe(document.body, {
        childList: true,
        attributes: true,
        subtree: true,
        attributeFilter: ['class', 'style', 'hidden', 'disabled', 'aria-hidden'],
    });
}

/**
 * Stop tracking mutations.
 */
export function stopMutationTracking() {
    _mutationObserver?.disconnect();
    _mutationObserver = null;
}

/**
 * Get recorded mutations.
 */
export function getMutations() {
    return [..._mutations];
}

// ============================================================================
// FULL PAGE SNAPSHOT
// ============================================================================

/**
 * Take a comprehensive page snapshot: structure + elements + forms.
 */
export function takeFullSnapshot(options = {}) {
    return {
        pageMap: buildPageMap(),
        elements: catalogInteractiveElements(options),
        forms: detectForms(),
        mutations: getMutations().slice(-20),
        meta: {
            url: location.href,
            title: document.title,
            domain: location.hostname,
            timestamp: Date.now(),
            docHeight: document.documentElement.scrollHeight,
            scrollY: window.scrollY,
        },
    };
}

// ============================================================================
// UTILITIES
// ============================================================================

function compactRect(rect) {
    return {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        w: Math.round(rect.width),
        h: Math.round(rect.height),
    };
}

function getElementText(el) {
    // Prefer aria-label, then direct text, then innerText
    return (
        el.getAttribute('aria-label') ||
        el.textContent?.trim()?.substring(0, 60) ||
        ''
    ).replace(/\s+/g, ' ').trim();
}

function getComputedZIndex(el) {
    const z = getComputedStyle(el).zIndex;
    return z !== 'auto' ? parseInt(z) || 0 : undefined;
}

function findLabelFor(input) {
    // 1. Explicit <label for="id">
    if (input.id) {
        const label = document.querySelector(`label[for="${CSS.escape(input.id)}"]`);
        if (label) return label.textContent?.trim()?.substring(0, 50);
    }
    // 2. Wrapping <label>
    const parent = input.closest('label');
    if (parent) {
        const text = parent.textContent?.trim()?.replace(input.value || '', '')?.trim();
        if (text) return text.substring(0, 50);
    }
    // 3. aria-label
    return input.getAttribute('aria-label') || input.getAttribute('placeholder') || undefined;
}
