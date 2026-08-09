/**
 * Web Automation Toolkit — DOM Analyzer
 * ========================================
 * Analyze page structure: forms, navigation, interactive elements.
 * Adapted from vibeclaw_extension/tools/dom-analyzer.js.
 */

/**
 * Analyze page type and key elements
 */
export function analyzePage() {
    const forms = analyzeforms();
    const nav = analyzeNavigation();
    const interactive = findInteractiveElements();

    return {
        url: window.location.href,
        title: document.title,
        pageType: detectPageType(),
        forms,
        navigation: nav,
        interactive,
        metrics: {
            totalElements: document.querySelectorAll('*').length,
            forms: forms.length,
            links: document.querySelectorAll('a[href]').length,
            buttons: document.querySelectorAll('button, [role="button"]').length,
            inputs: document.querySelectorAll('input, textarea, select').length,
            images: document.querySelectorAll('img').length,
            iframes: document.querySelectorAll('iframe').length
        }
    };
}

function detectPageType() {
    const url = window.location.href.toLowerCase();
    const body = document.body?.textContent?.toLowerCase() || '';
    const forms = document.querySelectorAll('form');

    if (url.includes('/login') || url.includes('/signin') || body.includes('sign in')) return 'login';
    if (url.includes('/signup') || url.includes('/register')) return 'signup';
    if (url.includes('/search') || document.querySelector('input[type="search"]')) return 'search';
    if (url.includes('/checkout') || url.includes('/cart')) return 'checkout';
    if (url.includes('/dashboard') || url.includes('/admin')) return 'dashboard';
    if (forms.length > 0 && document.querySelectorAll('input').length > 3) return 'form';
    if (document.querySelectorAll('table, [role="grid"]').length > 0) return 'list/table';
    if (document.querySelector('article, .post, .content')) return 'article';
    return 'general';
}

function analyzeforms() {
    return Array.from(document.querySelectorAll('form')).map((form, i) => {
        const inputs = Array.from(form.querySelectorAll('input, textarea, select')).map(el => ({
            tag: el.tagName.toLowerCase(),
            type: el.type || 'text',
            name: el.name || '',
            id: el.id || '',
            placeholder: el.placeholder || '',
            required: el.required,
            value: el.type === 'password' ? '' : el.value?.substring(0, 30) || ''
        }));

        return {
            idx: i,
            action: form.action || '',
            method: form.method || 'GET',
            id: form.id || '',
            inputCount: inputs.length,
            inputs,
            hasSubmitButton: !!form.querySelector('button[type="submit"], input[type="submit"]')
        };
    });
}

function analyzeNavigation() {
    const navElements = document.querySelectorAll('nav, [role="navigation"]');
    return Array.from(navElements).map((nav, i) => {
        const links = Array.from(nav.querySelectorAll('a')).map(a => ({
            text: a.textContent?.trim()?.substring(0, 30) || '',
            href: a.href || ''
        }));
        return { idx: i, linkCount: links.length, links: links.slice(0, 10) };
    });
}

function findInteractiveElements() {
    const selectors = 'button, [role="button"], a[href], input, textarea, select, [onclick], [tabindex]';
    const elements = document.querySelectorAll(selectors);
    const visible = [];

    elements.forEach(el => {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return;
        if (rect.top > window.innerHeight * 2) return; // too far below viewport

        visible.push({
            tag: el.tagName.toLowerCase(),
            type: el.type || el.getAttribute('role') || '',
            text: el.textContent?.trim()?.substring(0, 30) || '',
            id: el.id || '',
            visible: rect.top >= 0 && rect.top < window.innerHeight
        });
    });

    return visible.slice(0, 50);
}
