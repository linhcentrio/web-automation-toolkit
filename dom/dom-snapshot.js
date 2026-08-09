/**
 * Web Automation Toolkit — DOM Snapshot
 * ========================================
 * Accessibility-tree style DOM snapshot with ref labels.
 * Adapted from vibeclaw_extension/tools/dom-snapshot.js.
 */

let refCounter = 0;

/**
 * Take a snapshot of interactive/visible elements as labeled refs
 */
export function takeSnapshot(options = {}) {
    const maxElements = options.max_elements || 100;
    refCounter = 0;

    const selectors = [
        'a[href]', 'button', 'input', 'textarea', 'select',
        '[role="button"]', '[role="link"]', '[role="tab"]',
        '[role="menuitem"]', '[role="checkbox"]', '[role="radio"]',
        '[onclick]', '[contenteditable="true"]',
        'summary', 'details', 'label'
    ].join(', ');

    const elements = document.querySelectorAll(selectors);
    const results = [];

    for (const el of elements) {
        if (results.length >= maxElements) break;

        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;

        const ref = `@e${++refCounter}`;
        el.setAttribute('data-wat-ref', ref);

        const entry = {
            ref,
            tag: el.tagName.toLowerCase(),
            role: el.getAttribute('role') || '',
            type: el.type || '',
            text: getAccessibleText(el),
            name: el.name || '',
            id: el.id || '',
            href: el.tagName === 'A' ? el.getAttribute('href') || '' : undefined,
            value: el.type === 'password' ? '***' : (el.value?.substring(0, 50) || ''),
            checked: el.checked,
            disabled: el.disabled,
            visible: rect.top >= 0 && rect.top < window.innerHeight,
            rect: {
                x: Math.round(rect.x),
                y: Math.round(rect.y),
                w: Math.round(rect.width),
                h: Math.round(rect.height)
            }
        };

        // Clean undefined fields
        Object.keys(entry).forEach(k => {
            if (entry[k] === undefined || entry[k] === '' || entry[k] === false) delete entry[k];
        });

        results.push(entry);
    }

    return {
        url: window.location.href,
        title: document.title,
        viewportSize: { w: window.innerWidth, h: window.innerHeight },
        scrollPosition: { x: window.scrollX, y: window.scrollY },
        elementCount: results.length,
        elements: results
    };
}

/**
 * Get accessible name/text for an element
 */
function getAccessibleText(el) {
    // aria-label takes priority
    const ariaLabel = el.getAttribute('aria-label');
    if (ariaLabel) return ariaLabel.substring(0, 50);

    // title
    if (el.title) return el.title.substring(0, 50);

    // placeholder
    if (el.placeholder) return el.placeholder.substring(0, 50);

    // Text content (only for leaf elements)
    const text = el.textContent?.trim();
    if (text && text.length <= 50 && el.children.length <= 2) {
        return text;
    }
    if (text && text.length > 50) {
        return text.substring(0, 47) + '...';
    }

    // alt for images inside
    const img = el.querySelector('img');
    if (img?.alt) return img.alt.substring(0, 50);

    return '';
}

/**
 * Find element by ref label (@eN)
 */
export function findByRef(ref) {
    return document.querySelector(`[data-wat-ref="${ref}"]`);
}
