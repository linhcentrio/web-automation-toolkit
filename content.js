/**
 * Web Automation Toolkit — Content Script
 * ==========================================
 * Always-on auto-capture: records user actions, DOM state, and
 * page lifecycle events. Sends session data to background for
 * AI analysis and workflow generation.
 *
 * NOTE: Content scripts cannot use ES module imports. All DOM
 * observer functionality is inlined here to avoid module issues.
 */

(function () {
    'use strict';

    // Prevent double injection
    if (window.__WAT_CONTENT_LOADED) return;
    window.__WAT_CONTENT_LOADED = true;

    // ========================================================================
    // STATE
    // ========================================================================

    /** @type {Array} All recorded actions in current session */
    let sessionActions = [];
    /** @type {number} Session start timestamp */
    let sessionStart = Date.now();
    /** @type {boolean} Whether manual recording mode is active */
    let isManualRecording = false;
    /** @type {boolean} Whether auto-capture is running */
    let isAutoCapturing = true;
    /** @type {number} Snapshot interval ID */
    let snapshotInterval = null;
    /** @type {Array} DOM mutation summaries */
    let mutationLog = [];
    /** @type {Object|null} Latest DOM snapshot */
    let latestSnapshot = null;

    const MAX_ACTIONS = 500;
    const MAX_MUTATIONS = 100;
    const SNAPSHOT_INTERVAL_MS = 10000; // 10s

    // ========================================================================
    // INTERACTIVE ELEMENT SELECTOR
    // ========================================================================

    const INTERACTIVE_SELECTOR = [
        'a[href]', 'button', 'input', 'textarea', 'select',
        '[role="button"]', '[role="link"]', '[role="tab"]',
        '[role="menuitem"]', '[role="checkbox"]', '[role="radio"]',
        '[role="switch"]', '[role="textbox"]',
        '[onclick]', '[contenteditable="true"]',
    ].join(', ');

    // ========================================================================
    // MESSAGE HANDLER
    // ========================================================================

    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        const { type, action } = message;

        switch (type || action) {
            // --- Manual Recording (legacy compat) ---
            case 'START_RECORDING':
                isManualRecording = true;
                showRecordingBadge();
                sendResponse({ success: true, message: 'Recording started' });
                break;

            case 'STOP_RECORDING': {
                isManualRecording = false;
                removeRecordingBadge();
                const actions = [...sessionActions];
                sendResponse({ success: true, actions });
                break;
            }

            case 'GET_RECORDING_STATUS':
                sendResponse({
                    isRecording: isManualRecording,
                    isAutoCapturing,
                    actionCount: sessionActions.length,
                });
                break;

            // --- DOM Intelligence ---
            case 'GET_PAGE_INFO':
                sendResponse(getPageInfo());
                break;

            case 'DOM_SNAPSHOT':
                latestSnapshot = takeFullSnapshot(message.options);
                sendResponse(latestSnapshot);
                break;

            case 'GET_LATEST_SNAPSHOT':
                sendResponse(latestSnapshot || takeFullSnapshot());
                break;

            // --- Full Session ---
            case 'GET_SESSION':
                sendResponse(buildSessionData());
                break;

            case 'CLEAR_SESSION':
                sessionActions = [];
                mutationLog = [];
                latestSnapshot = null;
                sessionStart = Date.now();
                sendResponse({ success: true });
                break;

            case 'VALIDATE_SELECTORS_BATCH':
                sendResponse({
                    results: validateSelectorsBatch(message.items || []),
                });
                break;

            case 'REPAIR_SELECTORS_BATCH':
                sendResponse({
                    results: repairSelectorsBatch(message.items || []),
                });
                break;

            // --- Visual Overlays ---
            case 'HIGHLIGHT_ELEMENT':
                highlightBySelector(message.selector, message.options);
                sendResponse({ success: true });
                break;

            case 'CLEAR_HIGHLIGHTS':
                clearOverlays();
                sendResponse({ success: true });
                break;

            // --- Workflow Execution ---
            case 'EXECUTE_ACTION':
                executeAction(message.action)
                    .then(result => sendResponse(result))
                    .catch(err => sendResponse({ error: err.message }));
                return true; // async

            default:
                sendResponse({ error: `Unknown action: ${type || action}` });
        }

        return true;
    });

    // ========================================================================
    // AUTO-CAPTURE ENGINE (always on)
    // ========================================================================

    function initAutoCapture() {
        // Action listeners (capture phase to catch before stopPropagation)
        document.addEventListener('click', onClickCapture, true);
        document.addEventListener('input', onInputCapture, true);
        document.addEventListener('change', onChangeCapture, true);
        document.addEventListener('keydown', onKeyCapture, true);
        document.addEventListener('scroll', onScrollCapture, { passive: true, capture: true });
        document.addEventListener('copy', onClipboardCapture, true);
        document.addEventListener('paste', onClipboardCapture, true);

        // Page lifecycle
        window.addEventListener('hashchange', onNavigationCapture);
        window.addEventListener('popstate', onNavigationCapture);

        // Periodic DOM snapshots
        snapshotInterval = setInterval(() => {
            latestSnapshot = takeFullSnapshot({ maxElements: 100 });
        }, SNAPSHOT_INTERVAL_MS);

        // Initial snapshot
        setTimeout(() => {
            latestSnapshot = takeFullSnapshot({ maxElements: 150 });
        }, 1000);

        // Mutation tracking
        startMutationTracking();

        console.log('%c[WAT] ✅ Auto-capture active — listeners bound to document', 'color: #4caf50; font-weight: bold;');
        console.log('[WAT] 📊 Capture status:', { isAutoCapturing, sessionActionsCount: sessionActions.length, url: location.href });
    }

    // ========================================================================
    // ACTION RECORDING
    // ========================================================================

    function recordAction(action) {
        action.timestamp = Date.now();
        action.elapsed = Date.now() - sessionStart;
        action.url = location.href;

        sessionActions.push(action);
        if (sessionActions.length > MAX_ACTIONS) sessionActions.shift();

        console.log(`[WAT] 📝 Action #${sessionActions.length}:`, action.type, action.text?.substring(0, 20) || '');

        // Notify background of new action (fire-and-forget)
        try {
            chrome.runtime.sendMessage({
                type: 'SESSION_ACTION',
                action,
                total: sessionActions.length,
            }).then(r => {
                if (r) console.log('[WAT] ✅ Action sent to background, buffered:', r.buffered);
            }).catch(e => {
                console.warn('[WAT] ❌ sendMessage failed:', e.message);
            });
        } catch (e) {
            console.warn('[WAT] ❌ Extension context error:', e.message);
        }
    }

    function onClickCapture(event) {
        const el = event.target;
        if (el.closest('#wat-overlay-container, #wat-recording-badge')) return;

        try {
            const action = {
                type: 'click',
                selectors: buildRobustSelectors(el),
                tagName: el.tagName.toLowerCase(),
                text: getElementText(el),
                position: {
                    x: event.clientX,
                    y: event.clientY,
                    centerX: el.getBoundingClientRect ? Math.round(el.getBoundingClientRect().x + el.getBoundingClientRect().width / 2) : 0,
                    centerY: el.getBoundingClientRect ? Math.round(el.getBoundingClientRect().y + el.getBoundingClientRect().height / 2) : 0,
                },
                rect: el.getBoundingClientRect ? {
                    width: Math.round(el.getBoundingClientRect().width),
                    height: Math.round(el.getBoundingClientRect().height),
                } : undefined,
                role: el.getAttribute?.('role') || '',
                ariaLabel: el.getAttribute?.('aria-label') || '',
                id: el.id || '',
                button: event.button,
            };
            console.log('%c[WAT] 👆 CLICK', 'background: #4285f4; color: white; padding: 2px 6px; border-radius: 3px;', action.tagName, action.text?.substring(0, 30), action.selectors?.css);
            recordAction(action);
        } catch (e) {
            console.error('[WAT] Click capture error:', e);
        }
    }

    function onInputCapture(event) {
        const el = event.target;

        // Debounce: update last action if same element
        const last = sessionActions[sessionActions.length - 1];
        if (last && last.type === 'input') {
            const lastCss = last.selectors?.css;
            const currentCss = buildCssSelector(el, document.body);
            if (lastCss === currentCss) {
                last.value = el.type === 'password' ? '***' : el.value;
                last.timestamp = Date.now();
                return;
            }
        }

        recordAction({
            type: 'input',
            selectors: buildRobustSelectors(el),
            tagName: el.tagName.toLowerCase(),
            inputType: el.type || 'text',
            value: el.type === 'password' ? '***' : el.value,
            name: el.name || '',
            placeholder: el.placeholder || '',
            label: findLabelFor(el) || '',
        });
    }

    function onChangeCapture(event) {
        const el = event.target;
        if (el.tagName === 'SELECT') {
            recordAction({
                type: 'select',
                selectors: buildRobustSelectors(el),
                value: el.value,
                text: el.options?.[el.selectedIndex]?.text || '',
                name: el.name || '',
                label: findLabelFor(el) || '',
            });
        } else if (el.type === 'checkbox' || el.type === 'radio') {
            recordAction({
                type: 'toggle',
                selectors: buildRobustSelectors(el),
                checked: el.checked,
                inputType: el.type,
                name: el.name || '',
                label: findLabelFor(el) || '',
            });
        }
    }

    function onKeyCapture(event) {
        const special = ['Enter', 'Tab', 'Escape', 'Backspace', 'Delete',
            'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
        if (!special.includes(event.key) && !event.ctrlKey && !event.metaKey) return;

        recordAction({
            type: 'keypress',
            key: event.key,
            code: event.code,
            ctrlKey: event.ctrlKey,
            shiftKey: event.shiftKey,
            altKey: event.altKey,
            metaKey: event.metaKey,
            selectors: buildRobustSelectors(event.target),
        });
    }

    let _lastScrollTime = 0;
    function onScrollCapture() {
        const now = Date.now();
        if (now - _lastScrollTime < 2000) return; // Throttle to 2s
        _lastScrollTime = now;
        const scrollMax = Math.max(document.documentElement.scrollHeight - innerHeight, 0);

        recordAction({
            type: 'scroll',
            scrollY: Math.round(window.scrollY),
            scrollMax,
            percent: scrollMax > 0 ? Math.round((window.scrollY / scrollMax) * 100) : 0,
        });
    }

    function onClipboardCapture(event) {
        recordAction({
            type: event.type, // 'copy' or 'paste'
            selectors: buildRobustSelectors(event.target),
        });
    }

    function onNavigationCapture() {
        recordAction({
            type: 'navigate',
            url: location.href,
            title: document.title,
        });

        // Re-snapshot on navigation
        setTimeout(() => {
            latestSnapshot = takeFullSnapshot();
        }, 1500);
    }

    // ========================================================================
    // DOM INTELLIGENCE (inlined from dom-observer.js for content script compat)
    // ========================================================================

    // --- Shadow DOM Traversal ---

    function querySelectorAllDeep(selector, root = document) {
        const results = [];
        try { results.push(...root.querySelectorAll(selector)); } catch (e) { /* */ }
        const allElements = root.querySelectorAll('*');
        for (const el of allElements) {
            if (el.shadowRoot) {
                results.push(...querySelectorAllDeep(selector, el.shadowRoot));
            }
        }
        return results;
    }

    function isInShadowDOM(el) {
        let node = el;
        while (node) {
            if (node instanceof ShadowRoot) return true;
            node = node.parentNode;
        }
        return false;
    }

    function buildShadowPath(el) {
        const parts = [];
        let current = el;
        while (current) {
            if (current instanceof ShadowRoot) {
                parts.unshift(buildCssSelector(current.host, current.host.parentElement || document.body));
                current = current.host.parentNode;
            } else if (current === document.body || current === document.documentElement) {
                break;
            } else {
                current = current.parentNode;
            }
        }
        if (parts.length === 0) return null;
        return parts.join(' >>> ') + ' >>> ' + buildCssSelector(el, el.getRootNode());
    }

    // --- Selector Generation ---

    function buildRobustSelectors(el) {
        const selectors = {};
        const testId = el.getAttribute?.('data-testid') || el.getAttribute?.('data-test-id') || el.getAttribute?.('data-test');
        if (testId) selectors.testId = `[data-testid="${testId}"]`;
        if (el.id && !el.id.match(/^[\d:]|ember|react/i)) selectors.id = `#${CSS.escape(el.id)}`;
        const ariaLabel = el.getAttribute?.('aria-label');
        if (ariaLabel) selectors.aria = `[aria-label="${CSS.escape(ariaLabel)}"]`;
        if (el.name) selectors.name = `[name="${CSS.escape(el.name)}"]`;
        selectors.css = buildCssSelector(el, document.body);
        selectors.xpath = buildXPath(el);
        if (isInShadowDOM(el)) {
            const sp = buildShadowPath(el);
            if (sp) selectors.shadow = sp;
        }
        const text = getElementText(el);
        if (text && (!el.children || el.children.length === 0)) selectors.text = text.substring(0, 50);
        return selectors;
    }

    function buildCssSelector(el, stopAt) {
        const parts = [];
        let current = el;
        while (current && current !== stopAt && parts.length < 5) {
            let selector = current.tagName?.toLowerCase?.() || '*';
            if (current.id && !current.id.match(/^[\d:]|ember|react/i)) {
                parts.unshift(`#${CSS.escape(current.id)}`);
                break;
            }
            const testId = current.getAttribute?.('data-testid') || current.getAttribute?.('data-test-id') || current.getAttribute?.('data-test');
            if (testId) {
                selector = `[data-testid="${CSS.escape(testId)}"]`;
                parts.unshift(selector);
                break;
            }
            const name = current.getAttribute?.('name');
            const ariaLabel = current.getAttribute?.('aria-label');
            const role = current.getAttribute?.('role');
            const type = current.getAttribute?.('type');
            if (name) selector += `[name="${CSS.escape(name)}"]`;
            else if (ariaLabel) selector += `[aria-label="${CSS.escape(ariaLabel)}"]`;
            else if (role) selector += `[role="${CSS.escape(role)}"]`;
            else if (type && ['input', 'button'].includes(selector)) selector += `[type="${CSS.escape(type)}"]`;
            if (current.className && typeof current.className === 'string') {
                const classes = current.className.trim().split(/\s+/)
                    .filter(c => !c.match(/^(ng-|_|css-|sc-|emotion|jsx-|svelte-)/i))
                    .slice(0, 2);
                if (classes.length > 0 && classes[0] && !name && !ariaLabel && !role) {
                    selector += '.' + classes.map(c => CSS.escape(c)).join('.');
                }
            }
            const parent = current.parentElement;
            if (parent) {
                const siblings = Array.from(parent.children).filter(c => c.tagName === current.tagName);
                if (siblings.length > 1 && !name && !ariaLabel && !role && !testId) {
                    selector += `:nth-child(${siblings.indexOf(current) + 1})`;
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

    // --- Page Info ---

    function getPageInfo() {
        return {
            url: location.href,
            title: document.title,
            domain: location.hostname,
            forms: document.querySelectorAll('form').length,
            links: document.querySelectorAll('a').length,
            buttons: document.querySelectorAll('button, [role="button"]').length,
            inputs: document.querySelectorAll('input, textarea, select').length,
            iframes: document.querySelectorAll('iframe').length,
            shadowRoots: countShadowRoots(),
            viewport: { width: innerWidth, height: innerHeight },
            scrollHeight: document.documentElement.scrollHeight,
        };
    }

    function countShadowRoots() {
        let count = 0;
        const walk = (root) => {
            for (const el of root.querySelectorAll('*')) {
                if (el.shadowRoot) { count++; walk(el.shadowRoot); }
            }
        };
        walk(document);
        return count;
    }

    // --- Full Snapshot ---

    function takeFullSnapshot(options = {}) {
        const { maxElements = 150, visibleOnly = false } = options;
        const elements = [];

        const interactive = querySelectorAllDeep(INTERACTIVE_SELECTOR);
        for (const el of interactive) {
            if (elements.length >= maxElements) break;
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 && rect.height === 0) continue;
            if (visibleOnly && (rect.bottom < 0 || rect.top > innerHeight)) continue;

            elements.push({
                ref: `@e${elements.length + 1}`,
                tag: el.tagName.toLowerCase(),
                type: el.type || el.getAttribute?.('role') || '',
                text: getElementText(el),
                selectors: buildRobustSelectors(el),
                rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
                visible: rect.top >= 0 && rect.top < innerHeight,
                inShadow: isInShadowDOM(el),
                enabled: !el.disabled,
            });
        }

        // Detect forms
        const forms = [];
        for (const form of document.querySelectorAll('form')) {
            const fields = [];
            for (const inp of form.querySelectorAll('input, textarea, select')) {
                fields.push({
                    tag: inp.tagName.toLowerCase(),
                    type: inp.type || 'text',
                    name: inp.name || undefined,
                    label: findLabelFor(inp),
                    selector: buildRobustSelectors(inp).css,
                    required: inp.required || false,
                });
            }
            forms.push({
                action: form.action || undefined,
                method: (form.method || 'GET').toUpperCase(),
                selector: buildRobustSelectors(form).css,
                fields,
            });
        }

        // Page regions
        const regions = [];
        for (const { sel, role } of [
            { sel: 'header, [role="banner"]', role: 'header' },
            { sel: 'nav, [role="navigation"]', role: 'nav' },
            { sel: 'main, [role="main"]', role: 'main' },
            { sel: 'footer, [role="contentinfo"]', role: 'footer' },
        ]) {
            for (const el of document.querySelectorAll(sel)) {
                const rect = el.getBoundingClientRect();
                if (rect.width === 0 && rect.height === 0) continue;
                regions.push({
                    role,
                    tag: el.tagName.toLowerCase(),
                    rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
                });
            }
        }

        return {
            url: location.href,
            title: document.title,
            timestamp: Date.now(),
            viewport: { w: innerWidth, h: innerHeight },
            scrollY: Math.round(scrollY),
            docHeight: document.documentElement.scrollHeight,
            shadowRoots: countShadowRoots(),
            regions,
            elements,
            forms,
            elementCount: elements.length,
        };
    }

    // --- Mutation Tracking ---

    let _mutationObserver = null;

    function startMutationTracking() {
        if (_mutationObserver) return;
        _mutationObserver = new MutationObserver((records) => {
            let added = 0, removed = 0, changed = 0;
            for (const r of records) {
                if (r.type === 'childList') { added += r.addedNodes.length; removed += r.removedNodes.length; }
                else if (r.type === 'attributes') changed++;
            }
            if (added + removed + changed > 3) { // threshold to avoid noise
                mutationLog.push({ t: Date.now(), added, removed, changed });
                if (mutationLog.length > MAX_MUTATIONS) mutationLog.shift();
            }
        });

        _mutationObserver.observe(document.body, {
            childList: true,
            attributes: true,
            subtree: true,
            attributeFilter: ['class', 'style', 'hidden', 'disabled'],
        });
    }

    // --- Session Data Bundle ---

    function buildSessionData() {
        return {
            sessionId: `sess-${sessionStart}`,
            startTime: sessionStart,
            duration: Date.now() - sessionStart,
            url: location.href,
            title: document.title,
            domain: location.hostname,
            actions: sessionActions,
            actionCount: sessionActions.length,
            snapshot: latestSnapshot || takeFullSnapshot(),
            mutations: mutationLog.slice(-30),
            pageInfo: getPageInfo(),
        };
    }

    // --- Action Execution (for workflow replay) ---

    async function executeAction(action) {
        switch (action.type) {
            case 'scroll':
                window.scrollTo({ top: action.scrollY || 0, behavior: 'smooth' });
                return { success: true };

            case 'click': {
                const el = findElement(action.selectors);
                if (!el) return { error: `Element not found: ${JSON.stringify(action.selectors)}` };
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                await sleep(200);
                el.click();
                return { success: true };
            }

            case 'input': {
                const el = findElement(action.selectors);
                if (!el) return { error: `Element not found: ${JSON.stringify(action.selectors)}` };
                el.focus();
                el.value = action.value || '';
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
                return { success: true };
            }

            case 'select': {
                const el = findElement(action.selectors);
                if (!el) return { error: `Element not found: ${JSON.stringify(action.selectors)}` };
                el.value = action.value || '';
                el.dispatchEvent(new Event('change', { bubbles: true }));
                return { success: true };
            }

            case 'keypress': {
                const el = findElement(action.selectors);
                if (!el) return { error: `Element not found: ${JSON.stringify(action.selectors)}` };
                el.dispatchEvent(new KeyboardEvent('keydown', {
                    key: action.key, code: action.code,
                    ctrlKey: action.ctrlKey, shiftKey: action.shiftKey,
                    altKey: action.altKey, metaKey: action.metaKey,
                    bubbles: true,
                }));
                return { success: true };
            }

            case 'toggle': {
                const el = findElement(action.selectors);
                if (!el) return { error: `Element not found: ${JSON.stringify(action.selectors)}` };
                el.checked = !!action.checked;
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
                return { success: true };
            }

            default:
                return { error: `Unknown action type: ${action.type}` };
        }
    }

    /**
     * Find element using multiple selector strategies (self-healing).
     */
    function findElement(selectors) {
        return findElementDetailed(selectors)?.element || null;
    }

    function findElementDetailed(selectors) {
        if (!selectors) return null;

        // Priority: testId > id > aria > name > css > xpath > text
        const strategies = [
            ['testId', () => selectors.testId && document.querySelector(selectors.testId)],
            ['id', () => selectors.id && document.querySelector(selectors.id)],
            ['aria', () => selectors.aria && document.querySelector(selectors.aria)],
            ['name', () => selectors.name && document.querySelector(selectors.name)],
            ['css', () => selectors.css && document.querySelector(selectors.css)],
            ['xpath', () => selectors.xpath && evaluateXPath(selectors.xpath)],
            ['shadow', () => selectors.shadow && findInShadowDOM(selectors.shadow)],
            ['text', () => selectors.text && findByText(selectors.text)],
        ];

        for (const [matchedBy, strategy] of strategies) {
            try {
                const el = strategy();
                if (el) {
                    return { element: el, matchedBy };
                }
            } catch (e) { /* try next strategy */ }
        }
        return null;
    }

    function validateSelectorsBatch(items) {
        return items.map((item) => {
            const selectors = item?.selectors;
            const match = findElementDetailed(selectors);
            if (!match?.element) {
                return {
                    found: false,
                    matchedBy: null,
                    tagName: null,
                    text: null,
                };
            }

            return {
                found: true,
                matchedBy: match.matchedBy,
                tagName: match.element.tagName?.toLowerCase?.() || null,
                text: getElementText(match.element).substring(0, 80) || null,
            };
        });
    }

    function repairSelectorsBatch(items) {
        return items.map((item) => attemptRepairAction(item?.action || null));
    }

    function attemptRepairAction(action) {
        if (!action || !action.selectors) {
            return { repaired: false, reason: 'No selector data available' };
        }

        const existing = findElementDetailed(action.selectors);
        if (existing?.element) {
            return {
                repaired: false,
                found: true,
                matchedBy: existing.matchedBy,
                selectors: buildRobustSelectors(existing.element),
                text: getElementText(existing.element),
                tagName: existing.element.tagName?.toLowerCase?.() || null,
            };
        }

        const candidateMap = new Map();
        const tagName = action.tagName || null;
        const text = action.text || action.selectors?.text || '';
        const ariaLabel = action.ariaLabel || extractQuotedSelectorValue(action.selectors?.aria);
        const idValue = action.id || extractIdSelectorValue(action.selectors?.id);
        const nameValue = action.name || extractQuotedSelectorValue(action.selectors?.name);
        const label = action.label || action.placeholder || '';

        if (idValue) {
            addRepairCandidate(candidateMap, querySelectorAllDeep(`#${CSS.escape(idValue)}`), 95, 'id');
        }
        if (ariaLabel) {
            addRepairCandidate(candidateMap, querySelectorAllDeep(`[aria-label="${CSS.escape(ariaLabel)}"]`), 88, 'aria');
        }
        if (nameValue) {
            addRepairCandidate(candidateMap, querySelectorAllDeep(`[name="${CSS.escape(nameValue)}"]`), 82, 'name');
        }
        if (label) {
            addRepairCandidate(candidateMap, findByLabelText(label, action), 78, 'label');
        }
        if (text) {
            addRepairCandidate(candidateMap, findCandidatesByText(text, action), 76, 'text');
        }
        if (action.selectors?.css) {
            const simplifiedCss = simplifyCssSelector(action.selectors.css);
            if (simplifiedCss && simplifiedCss !== action.selectors.css) {
                addRepairCandidate(candidateMap, querySelectorAllDeep(simplifiedCss), 52, 'css_simplified');
            }
        }
        if (tagName) {
            addRepairCandidate(candidateMap, findFallbackByTag(action), 36, 'tag_fallback');
        }

        const ranked = Array.from(candidateMap.values())
            .sort((a, b) => b.score - a.score || b.reasons.size - a.reasons.size);
        const best = ranked[0];
        const runnerUp = ranked[1];

        if (!best || best.score < 45) {
            return { repaired: false, reason: 'No confident replacement found' };
        }
        if (runnerUp && Math.abs(best.score - runnerUp.score) < 8) {
            return { repaired: false, reason: 'Multiple candidate elements look equally likely' };
        }

        return {
            repaired: true,
            matchedBy: Array.from(best.reasons).join(', '),
            selectors: buildRobustSelectors(best.element),
            text: getElementText(best.element),
            tagName: best.element.tagName?.toLowerCase?.() || null,
            score: best.score,
        };
    }

    function addRepairCandidate(candidateMap, elements, score, reason) {
        for (const element of elements || []) {
            if (!(element instanceof Element)) continue;
            const current = candidateMap.get(element) || { element, score: 0, reasons: new Set() };
            current.score = Math.max(current.score, score);
            current.reasons.add(reason);
            if (getElementText(element)) current.score += 2;
            candidateMap.set(element, current);
        }
    }

    function findCandidatesByText(text, action) {
        const normalized = String(text || '').trim().toLowerCase();
        if (!normalized) return [];

        const pool = querySelectorAllDeep(INTERACTIVE_SELECTOR);
        const exact = [];
        const prefix = [];
        for (const element of pool) {
            if (!matchesActionTag(element, action)) continue;
            const elementText = getElementText(element).toLowerCase();
            if (!elementText) continue;
            if (elementText === normalized) exact.push(element);
            else if (elementText.startsWith(normalized) || normalized.startsWith(elementText)) prefix.push(element);
        }
        return exact.length > 0 ? exact : prefix;
    }

    function findByLabelText(labelText, action) {
        const normalized = String(labelText || '').trim().toLowerCase();
        if (!normalized) return [];

        const labels = Array.from(document.querySelectorAll('label'));
        const matches = [];
        for (const label of labels) {
            const text = label.textContent?.replace(/\s+/g, ' ').trim().toLowerCase() || '';
            if (!text || (!text.includes(normalized) && !normalized.includes(text))) continue;

            const target = label.control
                || (label.getAttribute('for') ? document.getElementById(label.getAttribute('for')) : null)
                || label.querySelector('input, textarea, select');
            if (target && matchesActionTag(target, action)) {
                matches.push(target);
            }
        }
        return matches;
    }

    function findFallbackByTag(action) {
        const selector = action.tagName || (action.type === 'click' ? INTERACTIVE_SELECTOR : 'input, textarea, select, button');
        return querySelectorAllDeep(selector).filter((element) => matchesActionTag(element, action)).slice(0, 8);
    }

    function matchesActionTag(element, action) {
        if (!element) return false;
        if (action.tagName && element.tagName?.toLowerCase?.() !== action.tagName) return false;
        if (action.inputType && element.getAttribute?.('type') && element.getAttribute('type') !== action.inputType) return false;
        return true;
    }

    function simplifyCssSelector(css) {
        if (!css) return '';
        return String(css)
            .replace(/:nth-child\(\d+\)/g, '')
            .replace(/\s*>\s*>/g, ' > ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function extractQuotedSelectorValue(selector) {
        const match = String(selector || '').match(/^[^=]+="([^"]+)"\]$/);
        return match ? match[1] : '';
    }

    function extractIdSelectorValue(selector) {
        return String(selector || '').startsWith('#') ? String(selector).slice(1) : '';
    }

    function evaluateXPath(xpath) {
        const result = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
        return result.singleNodeValue;
    }

    function findInShadowDOM(shadowPath) {
        const parts = shadowPath.split(' >>> ');
        let current = document;
        for (let i = 0; i < parts.length - 1; i++) {
            const host = current.querySelector(parts[i]);
            if (!host?.shadowRoot) return null;
            current = host.shadowRoot;
        }
        return current.querySelector(parts[parts.length - 1]);
    }

    function findByText(text) {
        const all = document.querySelectorAll('button, a, [role="button"], [role="link"], span, label');
        for (const el of all) {
            if (el.textContent?.trim()?.startsWith(text)) return el;
        }
        return null;
    }

    // ========================================================================
    // UTILITIES
    // ========================================================================

    function getElementText(el) {
        return (
            el.getAttribute?.('aria-label') ||
            el.textContent?.trim()?.substring(0, 60) ||
            ''
        ).replace(/\s+/g, ' ').trim();
    }

    function findLabelFor(input) {
        if (input.id) {
            const label = document.querySelector(`label[for="${CSS.escape(input.id)}"]`);
            if (label) return label.textContent?.trim()?.substring(0, 50);
        }
        const parent = input.closest('label');
        if (parent) {
            const text = parent.textContent?.trim()?.replace(input.value || '', '')?.trim();
            if (text) return text.substring(0, 50);
        }
        return input.getAttribute?.('aria-label') || input.placeholder || undefined;
    }

    function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

    // ========================================================================
    // VISUAL OVERLAYS
    // ========================================================================

    let overlayContainer = null;

    function ensureOverlayContainer() {
        if (overlayContainer && document.contains(overlayContainer)) return overlayContainer;
        overlayContainer = document.createElement('div');
        overlayContainer.id = 'wat-overlay-container';
        Object.assign(overlayContainer.style, {
            position: 'fixed', top: '0', left: '0', width: '100%', height: '100%',
            pointerEvents: 'none', zIndex: '2147483647'
        });
        document.body.appendChild(overlayContainer);
        return overlayContainer;
    }

    function highlightBySelector(selector, options = {}) {
        try {
            const el = document.querySelector(selector);
            if (!el) return;
            const container = ensureOverlayContainer();
            const rect = el.getBoundingClientRect();
            const color = options.color || '#6366f1';
            const box = document.createElement('div');
            Object.assign(box.style, {
                position: 'fixed',
                top: `${rect.top - 2}px`, left: `${rect.left - 2}px`,
                width: `${rect.width + 4}px`, height: `${rect.height + 4}px`,
                border: `2px solid ${color}`, borderRadius: '4px',
                backgroundColor: `${color}15`,
                transition: 'all 0.3s ease'
            });
            container.appendChild(box);
            setTimeout(() => { box.style.opacity = '0'; setTimeout(() => box.remove(), 300); }, options.duration || 2000);
        } catch (e) { /* invalid selector */ }
    }

    function clearOverlays() {
        if (overlayContainer) overlayContainer.innerHTML = '';
    }

    // ========================================================================
    // RECORDING BADGE (for manual recording mode)
    // ========================================================================

    function showRecordingBadge() {
        const badge = document.createElement('div');
        badge.id = 'wat-recording-badge';
        Object.assign(badge.style, {
            position: 'fixed', top: '8px', left: '50%', transform: 'translateX(-50%)',
            backgroundColor: '#ef4444', color: 'white',
            padding: '4px 14px', borderRadius: '20px',
            fontSize: '12px', fontWeight: '600', fontFamily: 'system-ui, sans-serif',
            zIndex: '2147483647', display: 'flex', alignItems: 'center', gap: '6px',
            boxShadow: '0 4px 12px rgba(239, 68, 68, 0.4)',
            animation: 'wat-badge-pulse 2s ease infinite'
        });
        badge.innerHTML = `<span style="width:8px;height:8px;background:white;border-radius:50%;animation:wat-badge-pulse 1s ease infinite"></span> REC`;
        const style = document.createElement('style');
        style.textContent = `@keyframes wat-badge-pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.7; } }`;
        badge.appendChild(style);
        document.body.appendChild(badge);
    }

    function removeRecordingBadge() {
        document.getElementById('wat-recording-badge')?.remove();
    }

    // ========================================================================
    // BOOT
    // ========================================================================

    initAutoCapture();
    console.log('[WAT] ✅ Content script loaded (auto-capture active)');
})();
