/**
 * Web Automation Toolkit — DOM Diff
 * ====================================
 * Compare two DOM snapshots to detect changes.
 * Adapted from vibeclaw_extension/tools/dom-diff.js.
 */

/**
 * Compare two snapshots from dom-snapshot.js
 * @param {Object} before - First snapshot
 * @param {Object} after - Second snapshot
 * @returns {Object} Diff result with added/removed/changed elements
 */
export function diffSnapshots(before, after) {
    if (!before?.elements || !after?.elements) {
        return { error: 'Invalid snapshots', added: [], removed: [], changed: [] };
    }

    const beforeMap = new Map(before.elements.map(e => [e.ref, e]));
    const afterMap = new Map(after.elements.map(e => [e.ref, e]));

    const added = [];
    const removed = [];
    const changed = [];

    // Find added and changed
    for (const [ref, afterEl] of afterMap) {
        const beforeEl = beforeMap.get(ref);
        if (!beforeEl) {
            added.push({ ...afterEl, changeType: 'added' });
        } else {
            const changes = compareElements(beforeEl, afterEl);
            if (changes.length > 0) {
                changed.push({
                    ref,
                    tag: afterEl.tag,
                    text: afterEl.text,
                    changes
                });
            }
        }
    }

    // Find removed
    for (const [ref, beforeEl] of beforeMap) {
        if (!afterMap.has(ref)) {
            removed.push({ ...beforeEl, changeType: 'removed' });
        }
    }

    return {
        urlChanged: before.url !== after.url,
        titleChanged: before.title !== after.title,
        beforeUrl: before.url,
        afterUrl: after.url,
        added,
        removed,
        changed,
        totalChanges: added.length + removed.length + changed.length,
        summary: `+${added.length} added, -${removed.length} removed, ~${changed.length} changed`
    };
}

/**
 * Compare two element objects and return differences
 */
function compareElements(before, after) {
    const changes = [];
    const keys = ['text', 'value', 'checked', 'disabled', 'visible', 'href'];

    for (const key of keys) {
        if (before[key] !== after[key]) {
            changes.push({
                property: key,
                before: before[key],
                after: after[key]
            });
        }
    }

    // Position change
    if (before.rect && after.rect) {
        const dx = Math.abs((before.rect.x || 0) - (after.rect.x || 0));
        const dy = Math.abs((before.rect.y || 0) - (after.rect.y || 0));
        if (dx > 5 || dy > 5) {
            changes.push({
                property: 'position',
                before: `(${before.rect.x},${before.rect.y})`,
                after: `(${after.rect.x},${after.rect.y})`
            });
        }
    }

    return changes;
}
