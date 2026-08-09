/**
 * Web Automation Toolkit — Element Highlighter
 * ================================================
 * Visual overlay for highlighting elements during automation.
 * Adapted from vibeclaw_extension/tools/element-highlighter.js.
 */

let overlayContainer = null;

function ensureContainer() {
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

export function highlightElement(el, options = {}) {
    const { color = '#6366f1', label = '', duration = 2000, style = 'border' } = options;
    if (!el) return;
    const container = ensureContainer();
    const rect = el.getBoundingClientRect();

    const box = document.createElement('div');
    box.className = 'wat-highlight-box';
    Object.assign(box.style, {
        position: 'fixed',
        top: `${rect.top - 2}px`, left: `${rect.left - 2}px`,
        width: `${rect.width + 4}px`, height: `${rect.height + 4}px`,
        border: `2px solid ${color}`, borderRadius: '4px',
        backgroundColor: style === 'fill' ? `${color}22` : 'transparent',
        transition: 'all 0.3s ease',
        animation: style === 'pulse' ? 'wat-pulse 1s ease infinite' : 'wat-fadeIn 0.2s ease'
    });

    if (label) {
        const labelEl = document.createElement('span');
        Object.assign(labelEl.style, {
            position: 'absolute', top: '-18px', left: '0',
            backgroundColor: color, color: 'white',
            padding: '1px 6px', borderRadius: '3px',
            fontSize: '10px', fontWeight: '600', fontFamily: 'monospace', whiteSpace: 'nowrap'
        });
        labelEl.textContent = label;
        box.appendChild(labelEl);
    }

    container.appendChild(box);
    if (duration > 0) {
        setTimeout(() => {
            box.style.opacity = '0';
            setTimeout(() => box.remove(), 300);
        }, duration);
    }
    return box;
}

export function showActionIndicator(actionName, targetEl) {
    if (!targetEl) return;
    const colors = { click: '#22c55e', type: '#6366f1', scroll: '#f59e0b', hover: '#8b5cf6' };
    const icons = { click: '👆', type: '⌨️', scroll: '↕️', hover: '👁️' };
    highlightElement(targetEl, {
        color: colors[actionName] || '#6366f1',
        label: `${icons[actionName] || '🔧'} ${actionName}`,
        duration: 1500, style: 'fill'
    });
}

export function showStepNumber(step, total) {
    const container = ensureContainer();
    const badge = document.createElement('div');
    Object.assign(badge.style, {
        position: 'fixed', top: '10px', right: '10px',
        backgroundColor: '#6366f1', color: 'white',
        padding: '6px 14px', borderRadius: '20px',
        fontSize: '12px', fontWeight: '600', fontFamily: 'system-ui, sans-serif',
        boxShadow: '0 4px 12px rgba(99, 102, 241, 0.4)', zIndex: '2147483647'
    });
    badge.textContent = `Step ${step}/${total}`;
    container.appendChild(badge);
    setTimeout(() => badge.remove(), 3000);
    return badge;
}

export function clearAllHighlights() {
    if (overlayContainer) overlayContainer.innerHTML = '';
}

// Inject CSS animations
if (typeof document !== 'undefined') {
    const style = document.createElement('style');
    style.textContent = `
        @keyframes wat-fadeIn { from { opacity: 0; transform: scale(0.95); } to { opacity: 1; transform: scale(1); } }
        @keyframes wat-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.5; } }
    `;
    document.head?.appendChild(style);
}
