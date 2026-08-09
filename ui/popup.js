/**
 * Web Automation Toolkit — Popup Controller
 */
document.addEventListener('DOMContentLoaded', async () => {
    // Load status
    try {
        const result = await chrome.runtime.sendMessage({ type: 'GET_NETWORK_REQUESTS' });
        if (result) {
            document.getElementById('request-count').textContent = result.count || 0;
            const status = document.getElementById('capture-status');
            if (result.isCapturing) {
                status.textContent = 'Active';
                status.classList.add('active');
            } else {
                status.textContent = 'Paused';
                status.classList.remove('active');
                status.classList.add('value-small');
            }
        }
    } catch (e) {
        console.warn('Status load failed:', e);
    }

    // Open side panel — must call sidePanel.open() directly in the click
    // handler to preserve the user-gesture context (cannot route through
    // background.js message passing, as that breaks the gesture chain).
    document.getElementById('btn-open-panel')?.addEventListener('click', async () => {
        try {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tab) await chrome.sidePanel.open({ windowId: tab.windowId });
        } catch (e) {
            console.warn('[WAT] Side panel open failed:', e);
        }
        window.close();
    });
});
