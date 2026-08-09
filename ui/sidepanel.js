/**
 * Web Automation Toolkit — Side Panel Controller
 * =================================================
 * Handles tab switching, network request display, recording controls,
 * and AI chat interaction.
 */

// ============================================================================
// STATE
// ============================================================================

let activeTab = 'capture';
let captureFilter = 'all'; // 'all' | 'network' | 'actions'
let selectedRequest = null;
let allRequests = [];
let liveActions = [];
let stats = { total: 0, '2xx': 0, actions: 0, totalDuration: 0 };
let discoveredSkills = [];
let savedWorkflows = [];
let lastAIContext = null;

// ============================================================================
// INITIALIZATION
// ============================================================================

document.addEventListener('DOMContentLoaded', () => {
    initTabs();
    initCaptureTab();
    initWorkflowsTab();
    initAITab();
    initHeader();
    loadInitialData();
    listenForLiveUpdates();
});

// ============================================================================
// TAB NAVIGATION
// ============================================================================

function initTabs() {
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const tab = btn.dataset.tab;
            if (tab === activeTab) return;

            // Update tab buttons
            document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            // Update panels
            document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
            document.getElementById(`tab-${tab}`)?.classList.add('active');

            activeTab = tab;
            if (tab === 'workflows') {
                loadWorkflows();
            }
        });
    });
}

// ============================================================================
// HEADER ACTIONS
// ============================================================================

function initHeader() {
    document.getElementById('btn-clear')?.addEventListener('click', async () => {
        await sendMessage({ type: 'CLEAR_NETWORK' });
        await sendMessage({ type: 'CLEAR_SESSION' });
        allRequests = [];
        liveActions = [];
        discoveredSkills = [];
        lastAIContext = null;
        stats = { total: 0, '2xx': 0, actions: 0, totalDuration: 0 };
        updateStats();
        renderRequestList();
        updateCaptureBadge();
        renderSkillCards([]);
        updateSessionInfo();
        const actContainer = document.getElementById('recorded-actions');
        if (actContainer) actContainer.innerHTML = `<div class="empty-state"><div class="empty-icon">🎬</div><p>Đang tự động capture mọi thao tác</p></div>`;
    });
}

// ============================================================================
// NETWORK TAB
// ============================================================================

function initCaptureTab() {
    // Toggle capture on/off
    document.getElementById('btn-capture-toggle')?.addEventListener('click', async () => {
        const result = await sendMessage({ type: 'TOGGLE_CAPTURE' });
        updateCaptureButton(result?.isCapturing);
    });

    // Filter toggle (All / Network / Actions)
    document.querySelectorAll('.capture-filter').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.capture-filter').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            captureFilter = btn.dataset.filter;
            applyCaptureFilter();
        });
    });

    // Analyze
    document.getElementById('btn-analyze')?.addEventListener('click', async () => {
        const result = await sendMessage({ type: 'ANALYZE_ENDPOINTS' });
        if (result?.endpoints) showAnalysis(result.endpoints, result.summary);
    });

    // Close detail
    document.getElementById('btn-close-detail')?.addEventListener('click', () => {
        document.getElementById('request-detail')?.classList.add('hidden');
        selectedRequest = null;
    });

    // Close analysis
    document.getElementById('btn-close-analysis')?.addEventListener('click', () => {
        document.getElementById('analysis-results')?.classList.add('hidden');
    });

    // Detail tabs
    document.querySelectorAll('.detail-tab').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.detail-tab').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            showDetailContent(btn.dataset.dtab);
        });
    });

    // Auto-load actions from content script
    loadLiveActions();

    // Continuous polling for actions when capture tab is active (3s)
    setInterval(() => {
        if (activeTab === 'capture') {
            loadLiveActions();
        }
    }, 3000);
}

function applyCaptureFilter() {
    const netList = document.getElementById('request-list');
    const actList = document.getElementById('recorded-actions');
    if (!netList || !actList) return;

    if (captureFilter === 'network') {
        netList.classList.remove('hidden');
        actList.classList.add('hidden');
    } else if (captureFilter === 'actions') {
        netList.classList.add('hidden');
        actList.classList.remove('hidden');
        renderRecordedActions(liveActions);
    } else { // 'all'
        netList.classList.remove('hidden');
        actList.classList.add('hidden');
    }
}

async function loadLiveActions() {
    try {
        const result = await sendMessage({ type: 'GET_LIVE_SESSION' });
        console.log('[WAT-Panel] loadLiveActions result:', {
            actionsLen: result?.actions?.length || 0,
            bufferCount: result?.bufferCount || 0,
            error: result?.error,
        });
        if (result?.actions?.length > 0) {
            liveActions = result.actions;
            stats.actions = liveActions.length;
            updateStats();
            updateCaptureBadge();
            if (captureFilter === 'actions') {
                renderRecordedActions(liveActions);
            }
        } else if (result?.bufferCount > 0) {
            // Fallback to action buffer from background
            const bufResult = await sendMessage({ type: 'GET_ACTION_BUFFER' });
            console.log('[WAT-Panel] Fallback buffer:', bufResult?.actions?.length);
            if (bufResult?.actions?.length > 0) {
                liveActions = bufResult.actions;
                stats.actions = liveActions.length;
                updateStats();
                updateCaptureBadge();
                if (captureFilter === 'actions') {
                    renderRecordedActions(liveActions);
                }
            }
        }
    } catch (e) {
        console.warn('[WAT-Panel] loadLiveActions error:', e.message);
    }
}

async function loadInitialData() {
    const result = await sendMessage({ type: 'GET_NETWORK_REQUESTS' });
    if (result?.requests) {
        allRequests = result.requests;
        recalcStats();
        updateStats();
        renderRequestList();
        updateCaptureButton(result.isCapturing);
    }
}

function listenForLiveUpdates() {
    chrome.runtime.onMessage.addListener((message) => {
        if (message.type === 'NETWORK_REQUEST') {
            allRequests.push(message.request);
            updateStatsIncremental(message.request);
            updateStats();
            appendRequestItem(message.request);
            updateCaptureBadge();
        }
        if (message.type === 'SESSION_ACTION' && message.action) {
            liveActions.push(message.action);
            if (liveActions.length > 300) liveActions.shift();
            stats.actions = liveActions.length;
            updateStats();
            updateCaptureBadge();
            if (activeTab === 'capture' && captureFilter === 'actions') {
                appendSingleAction(message.action);
            }
        }
    });
}

function recalcStats() {
    stats = { total: 0, '2xx': 0, actions: liveActions.length, totalDuration: 0 };
    for (const req of allRequests) {
        stats.total++;
        stats.totalDuration += req.duration || 0;
        if (req.status >= 200 && req.status < 300) stats['2xx']++;
    }
}

function updateStatsIncremental(req) {
    stats.total++;
    stats.totalDuration += req.duration || 0;
    if (req.status >= 200 && req.status < 300) stats['2xx']++;
}

function updateStats() {
    const el = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    el('stat-total', stats.total);
    el('stat-2xx', stats['2xx']);
    el('stat-actions', stats.actions);
    const avg = stats.total > 0 ? Math.round(stats.totalDuration / stats.total) : 0;
    el('stat-avg-time', `${avg}ms`);
}

function updateCaptureBadge() {
    const badge = document.getElementById('capture-count');
    if (badge) {
        const total = allRequests.length + liveActions.length;
        badge.textContent = total;
        badge.classList.toggle('hidden', total === 0);
    }
}

function updateCaptureButton(isCapturing) {
    const btn = document.getElementById('btn-capture-toggle');
    if (!btn) return;
    const dot = btn.querySelector('.capture-dot');
    if (isCapturing) {
        btn.innerHTML = '<span class="capture-dot recording"></span> Capturing';
        btn.classList.add('primary');
    } else {
        btn.innerHTML = '<span class="capture-dot"></span> Paused';
        btn.classList.remove('primary');
    }
}

function renderRequestList() {
    const container = document.getElementById('request-list');
    if (!container) return;

    if (allRequests.length === 0) {
        container.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">📡</div>
                <p>Mở website để bắt đầu capture</p>
                <p class="empty-hint">Chỉ XHR/Fetch requests</p>
            </div>`;
        return;
    }

    container.innerHTML = '';
    for (const req of allRequests.slice(-200)) {
        appendRequestItem(req, container);
    }
    container.scrollTop = container.scrollHeight;
}

function appendRequestItem(req, container) {
    container = container || document.getElementById('request-list');
    if (!container) return;

    // Remove empty state
    const empty = container.querySelector('.empty-state');
    if (empty) empty.remove();

    const item = document.createElement('div');
    item.className = 'request-item';
    item.addEventListener('click', () => showRequestDetail(req));

    const methodClass = `method-${(req.method || 'GET').toLowerCase()}`;
    const statusClass = req.status >= 500 ? 'status-5xx' :
                       req.status >= 400 ? 'status-4xx' :
                       req.status >= 300 ? 'status-3xx' :
                       req.status >= 200 ? 'status-2xx' : 'status-0';

    // Extract path
    let path = req.url;
    try { path = new URL(req.url).pathname + new URL(req.url).search; } catch (e) {}
    if (path.length > 60) path = path.substring(0, 57) + '...';

    const duration = req.duration ? `${req.duration}ms` : '—';

    item.innerHTML = `
        <span class="method-badge ${methodClass}">${req.method || 'GET'}</span>
        <span class="req-url" title="${escapeHtml(req.url)}">${escapeHtml(path)}</span>
        <span class="req-status ${statusClass}">${req.status || '—'}</span>
        <span class="req-time">${duration}</span>
    `;

    container.appendChild(item);

    // Auto-scroll
    container.scrollTop = container.scrollHeight;
}

function showRequestDetail(req) {
    selectedRequest = req;
    const panel = document.getElementById('request-detail');
    if (!panel) return;

    panel.classList.remove('hidden');
    document.getElementById('detail-method').textContent = req.method || 'GET';
    document.getElementById('detail-method').className = `method-badge method-${(req.method || 'GET').toLowerCase()}`;

    let shortUrl = req.url;
    try { shortUrl = new URL(req.url).pathname; } catch (e) {}
    document.getElementById('detail-url').textContent = shortUrl;
    document.getElementById('detail-url').title = req.url;

    // Reset to headers tab
    document.querySelectorAll('.detail-tab').forEach(b => b.classList.remove('active'));
    document.querySelector('.detail-tab[data-dtab="headers"]')?.classList.add('active');
    showDetailContent('headers');
}

function showDetailContent(tab) {
    const pre = document.getElementById('detail-text');
    if (!pre || !selectedRequest) return;

    switch (tab) {
        case 'headers':
            let headersText = `── Request Headers ──\n`;
            if (selectedRequest.requestHeaders) {
                for (const [k, v] of Object.entries(selectedRequest.requestHeaders)) {
                    headersText += `${k}: ${v}\n`;
                }
            }
            headersText += `\n── Response Headers ──\n`;
            if (selectedRequest.responseHeaders) {
                for (const [k, v] of Object.entries(selectedRequest.responseHeaders)) {
                    headersText += `${k}: ${v}\n`;
                }
            }
            pre.textContent = headersText;
            break;

        case 'body':
            if (selectedRequest.requestBody) {
                try {
                    pre.textContent = JSON.stringify(JSON.parse(selectedRequest.requestBody), null, 2);
                } catch {
                    pre.textContent = selectedRequest.requestBody;
                }
            } else {
                pre.textContent = '(no request body)';
            }
            break;

        case 'response':
            pre.textContent = '(Response body requires CDP capture — click 🔍 Analyze)';
            break;

        case 'curl':
            pre.textContent = generateCurl(selectedRequest);
            break;
    }
}

function generateCurl(req) {
    let curl = `curl '${req.url}'`;
    curl += ` \\\n  -X ${req.method || 'GET'}`;
    if (req.requestHeaders) {
        for (const [k, v] of Object.entries(req.requestHeaders)) {
            if (k.toLowerCase() !== 'cookie') {
                curl += ` \\\n  -H '${k}: ${v}'`;
            }
        }
    }
    if (req.requestBody) {
        curl += ` \\\n  --data-raw '${req.requestBody.substring(0, 2000)}'`;
    }
    return curl;
}

// ============================================================================
// ANALYSIS
// ============================================================================

function showAnalysis(endpoints, summary) {
    const panel = document.getElementById('analysis-results');
    const list = document.getElementById('analysis-list');
    if (!panel || !list) return;

    panel.classList.remove('hidden');
    list.innerHTML = '';

    if (summary) {
        const summaryEl = document.createElement('div');
        summaryEl.className = 'stats-bar';
        summaryEl.innerHTML = `
            <div class="stat"><span class="stat-value">${summary.total || 0}</span><span class="stat-label">Requests</span></div>
            <div class="stat"><span class="stat-value">${endpoints.length}</span><span class="stat-label">Endpoints</span></div>
            <div class="stat"><span class="stat-value">${summary.errorRate || '0%'}</span><span class="stat-label">Errors</span></div>
        `;
        list.appendChild(summaryEl);
    }

    for (const ep of endpoints) {
        const card = document.createElement('div');
        card.className = 'endpoint-card';
        card.innerHTML = `
            <div class="ep-url">${escapeHtml(ep.urlTemplate || ep.url)}</div>
            <div class="ep-meta">
                ${ep.methods?.map(m => `<span class="ep-badge method-${m.toLowerCase()}">${m}</span>`).join('') || ''}
                <span>×${ep.callCount}</span>
                <span>${ep.avgDuration}ms avg</span>
                ${ep.platform ? `<span class="ep-badge" style="background:rgba(99,102,241,0.15);color:var(--accent)">${ep.platform}</span>` : ''}
                <span>Score: ${ep.score}</span>
            </div>
        `;
        list.appendChild(card);
    }
}

// ============================================================================
// ACTION RENDERING (used by Capture tab actions filter)
// ============================================================================

function appendSingleAction(action) {
    const container = document.getElementById('recorded-actions');
    if (!container) return;

    // Remove empty state
    const empty = container.querySelector('.empty-state');
    if (empty) empty.remove();

    const icons = {
        click: '👆', input: '⌨️', keypress: '⏎', select: '📋',
        navigate: '🔗', scroll: '📜', toggle: '🔘', copy: '📋',
        paste: '📌',
    };

    const item = document.createElement('div');
    item.className = 'action-item';
    const icon = icons[action.type] || '🔧';
    const desc = action.type === 'click' ? `Click "${action.text || action.tagName || ''}"` :
                 action.type === 'input' ? `Type in ${action.tagName || ''}[${action.inputType || ''}]` :
                 action.type === 'keypress' ? `Key: ${action.key}` :
                 action.type === 'select' ? `Select: ${action.text}` :
                 action.type === 'scroll' ? `Scroll ${action.percent || 0}%` :
                 action.type === 'navigate' ? `Navigate: ${action.title || action.url || ''}` :
                 action.type === 'toggle' ? `Toggle ${action.inputType}: ${action.checked}` :
                 action.type;
    const time = action.elapsed ? `+${(action.elapsed / 1000).toFixed(1)}s` : '';

    item.innerHTML = `
        <span class="action-icon">${icon}</span>
        <span class="action-text" title="${escapeHtml(JSON.stringify(action.selectors || {}))}">${escapeHtml(desc)}</span>
        <span class="action-time">${time}</span>
    `;
    container.appendChild(item);
    container.scrollTop = container.scrollHeight;
}

function renderRecordedActions(actions) {
    const container = document.getElementById('recorded-actions');
    if (!container) return;

    if (!actions?.length) {
        container.innerHTML = `<div class="empty-state"><div class="empty-icon">🎬</div><p>Đang tự động capture mọi thao tác</p><p class="empty-hint">Tương tác với website để bắt đầu ghi</p></div>`;
        return;
    }

    container.innerHTML = '';
    const icons = {
        click: '👆', input: '⌨️', keypress: '⏎', select: '📋',
        navigate: '🔗', scroll: '📜', toggle: '🔘', copy: '📋',
        paste: '📌',
    };

    for (const action of actions.slice(-100)) {
        const item = document.createElement('div');
        item.className = 'action-item';
        const icon = icons[action.type] || '🔧';
        const desc = action.type === 'click' ? `Click "${action.text || action.tagName || ''}"` :
                     action.type === 'input' ? `Type in ${action.tagName || ''}[${action.inputType || ''}]` :
                     action.type === 'keypress' ? `Key: ${action.key}` :
                     action.type === 'select' ? `Select: ${action.text}` :
                     action.type === 'scroll' ? `Scroll ${action.percent || 0}%` :
                     action.type === 'navigate' ? `Navigate: ${action.title || ''}` :
                     action.type;
        const time = action.elapsed ? `+${(action.elapsed / 1000).toFixed(1)}s` : '';

        item.innerHTML = `
            <span class="action-icon">${icon}</span>
            <span class="action-text" title="${escapeHtml(JSON.stringify(action.selectors || {}))}">${escapeHtml(desc)}</span>
            <span class="action-time">${time}</span>
        `;
        container.appendChild(item);
    }
    container.scrollTop = container.scrollHeight;
}

// ============================================================================
// WORKFLOWS TAB
// ============================================================================

function initWorkflowsTab() {
    document.getElementById('btn-refresh-workflows')?.addEventListener('click', () => {
        loadWorkflows();
    });
    loadWorkflows();
}

async function loadWorkflows() {
    const result = await sendMessage({ type: 'LIST_WORKFLOWS' });
    savedWorkflows = Array.isArray(result) ? result : [];
    renderWorkflowList();
}

function renderWorkflowList() {
    const container = document.getElementById('workflow-list');
    if (!container) return;

    if (savedWorkflows.length === 0) {
        container.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">📋</div>
                <p>Chưa có workflow nào</p>
                <p class="empty-hint">Dùng AI Agent để build workflow từ network log hoặc record thao tác để lưu workflow mới</p>
            </div>`;
        return;
    }

    container.innerHTML = '';
    for (const workflow of savedWorkflows) {
        const validation = workflow.validation;
        const lastRun = workflow.lastRunSummary;
        const historyPreview = workflow.runHistoryPreview || [];
        const item = document.createElement('div');
        item.className = 'workflow-item';
        item.innerHTML = `
            <div class="workflow-head">
                <div class="workflow-info">
                    <div class="workflow-name">${escapeHtml(workflow.name || 'Untitled workflow')}</div>
                    <div class="workflow-meta">
                        <span>${workflow.actionCount || 0} actions</span>
                        <span>${workflow.runCount || 0} runs</span>
                        <span>${formatRelativeTime(workflow.createdAt)}</span>
                    </div>
                    ${validation ? `<div class="workflow-status-row">
                        <span class="workflow-status ${escapeHtml(validation.status)}">${escapeHtml(validation.status)} ${validation.reliabilityScore ?? 0}/100</span>
                        <span class="workflow-status subtle">${validation.blockingIssues || 0} blocking</span>
                        <span class="workflow-status subtle">${validation.warningCount || 0} warnings</span>
                        ${validation.autoRepair?.repairedCount ? `<span class="workflow-status subtle">auto-repaired ${validation.autoRepair.repairedCount}</span>` : ''}
                    </div>` : ''}
                    ${lastRun ? `<div class="workflow-run-summary ${lastRun.success ? 'success' : 'error'}">
                        Last run: ${lastRun.success ? 'success' : `${lastRun.errors} error(s)`} ${lastRun.completedAt ? `• ${formatRelativeTime(lastRun.completedAt)}` : ''}
                        ${renderFailureSummary(lastRun.failures)}
                    </div>` : ''}
                    ${renderRunHistoryPreview(historyPreview.slice(lastRun ? 1 : 0))}
                    ${workflow.startUrl ? `<div class="workflow-start-url" title="${escapeHtml(workflow.startUrl)}">${escapeHtml(workflow.startUrl)}</div>` : ''}
                </div>
                <div class="workflow-actions">
                    <button class="control-btn ghost" data-action="validate">✓ Validate</button>
                    <button class="control-btn secondary" data-action="replay">▶ Replay</button>
                    <button class="control-btn ghost" data-action="export">⤓ Export</button>
                    <button class="control-btn danger" data-action="delete">✕ Delete</button>
                </div>
            </div>`;

        item.querySelector('[data-action="validate"]')?.addEventListener('click', async () => {
            const result = await sendMessage({ type: 'VALIDATE_WORKFLOW', data: { id: workflow.id } });
            if (result?.validation) {
                appendChatMessage('assistant', formatValidationMessage(workflow.name, result.validation));
                await loadWorkflows();
            } else {
                appendChatMessage('assistant', `❌ Validation failed for workflow "${workflow.name}"`);
            }
        });

        item.querySelector('[data-action="replay"]')?.addEventListener('click', async () => {
            const result = await sendMessage({ type: 'REPLAY_WORKFLOW', data: { id: workflow.id } });
            if (result?.error) {
                appendChatMessage('assistant', `❌ Replay failed: ${result.error}`);
            } else {
                appendChatMessage('assistant', formatReplayMessage(workflow.name, result));
            }
            await loadWorkflows();
        });

        item.querySelector('[data-action="export"]')?.addEventListener('click', async () => {
            const result = await sendMessage({ type: 'EXPORT_WORKFLOW', data: { id: workflow.id } });
            if (!result?.json) {
                appendChatMessage('assistant', `❌ Export failed for workflow "${workflow.name}"`);
                return;
            }
            try {
                await navigator.clipboard.writeText(result.json);
                appendChatMessage('assistant', `📋 Exported workflow "${workflow.name}" to clipboard`);
            } catch {
                appendChatMessage('assistant', `ℹ️ Workflow JSON ready but clipboard write failed for "${workflow.name}"`);
            }
        });

        item.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
            const result = await sendMessage({ type: 'DELETE_WORKFLOW', data: { id: workflow.id } });
            if (result?.success) {
                await loadWorkflows();
            } else {
                appendChatMessage('assistant', `❌ Delete failed for workflow "${workflow.name}"`);
            }
        });

        container.appendChild(item);
    }
}

// ============================================================================
// AI TAB
// ============================================================================

function initAITab() {
    const sendBtn = document.getElementById('btn-ai-send');
    const input = document.getElementById('ai-input');
    const providerSelect = document.getElementById('ai-provider');

    sendBtn?.addEventListener('click', () => sendAIMessage());
    input?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendAIMessage();
        }
    });

    // Provider selector
    providerSelect?.addEventListener('change', async (e) => {
        const result = await sendMessage({ type: 'AI_SET_ACTIVE', data: { provider: e.target.value } });
        if (result) updateAIStatus(result.name);
    });

    // Quick action buttons
    document.getElementById('btn-auto-analyze')?.addEventListener('click', handleAutoAnalyze);
    document.getElementById('btn-build-workflow')?.addEventListener('click', handleBuildWorkflow);
    document.getElementById('btn-generate-app')?.addEventListener('click', handleGenerateApp);

    // Skill cards toggle
    document.getElementById('btn-toggle-skills')?.addEventListener('click', () => {
        const header = document.getElementById('btn-toggle-skills');
        const list = document.getElementById('skill-cards-list');
        header?.classList.toggle('collapsed');
        list?.classList.toggle('collapsed');
    });

    loadAIProviderStatus();

    // Listen for streaming chunks
    chrome.runtime.onMessage.addListener((message) => {
        if (message.type === 'AI_STREAM_CHUNK' && message.chunk) {
            const chat = document.getElementById('ai-chat');
            const lastMsg = chat?.querySelector('.chat-msg.assistant:last-child');
            if (lastMsg && lastMsg.dataset.streaming === 'true') {
                if (lastMsg.dataset.firstChunk !== 'false') {
                    lastMsg.textContent = '';
                    lastMsg.dataset.firstChunk = 'false';
                }
                lastMsg.textContent += message.chunk;
                chat.scrollTop = chat.scrollHeight;
            }
        }
    });
}

// ── Quick Action Handlers ──

async function handleAutoAnalyze() {
    const btn = document.getElementById('btn-auto-analyze');
    btn?.classList.add('loading');
    btn.textContent = '⏳ Analyzing...';

    try {
        // 1. Extract skills from traffic
        const skillResult = await sendMessage({ type: 'EXTRACT_SKILLS' });
        const context = await sendMessage({ type: 'BUILD_AI_CONTEXT' });
        syncAIContext({
            ...context,
            skills: skillResult?.skills || context?.skills || [],
        });

        const chat = document.getElementById('ai-chat');
        const empty = chat?.querySelector('.empty-state');
        if (empty) empty.remove();

        if (discoveredSkills.length === 0) {
            appendChatMessage('assistant',
                '📡 Không tìm thấy API endpoints. Hãy browse website và tương tác để capture thêm network traffic.');
        } else {
            // Auto-analyze with AI
            const skillsSummary = discoveredSkills.slice(0, 10).map(s =>
                `• ${s.method} ${s.name} — ${s.description}${s.auth_required ? ' 🔒' : ''}`
            ).join('\n');

            appendChatMessage('assistant',
                `⚡ Đã phát hiện **${discoveredSkills.length} API Skills** từ traffic:\n\n${skillsSummary}\n\n` +
                `Bạn có thể:\n• Hỏi "gọi API [tên]" để execute trực tiếp\n• Nhấn ▶ trên skill card\n• Nhấn 🔄 Build Workflow để tạo automation`);
        }
    } catch (e) {
        appendChatMessage('assistant', `❌ Error: ${e.message}`);
    } finally {
        btn?.classList.remove('loading');
        btn.textContent = '⚡ Auto Analyze';
    }
}

async function handleBuildWorkflow() {
    const btn = document.getElementById('btn-build-workflow');
    btn?.classList.add('loading');

    try {
        await sendMessage({ type: 'EXTRACT_SKILLS' });
        const context = await sendMessage({ type: 'BUILD_AI_CONTEXT' });
        syncAIContext(context);
        if (!context?.networkCount) {
            appendChatMessage('assistant', '📡 Chưa có network log để build workflow. Hãy mở website và tương tác trước.');
            return;
        }
        const prompt = buildWorkflowPrompt(context);
        await sendAIMessageWithPrompt(prompt, 'Build Workflow', context);
    } finally {
        btn?.classList.remove('loading');
    }
}

async function handleGenerateApp() {
    const btn = document.getElementById('btn-generate-app');
    btn?.classList.add('loading');

    try {
        const context = await sendMessage({ type: 'BUILD_AI_CONTEXT' });
        syncAIContext(context);
        const prompt = buildGenerateAppPrompt(context);
        await sendAIMessageWithPrompt(prompt, 'Generate App', context);
    } finally {
        btn?.classList.remove('loading');
    }
}

function buildWorkflowPrompt(context) {
    let prompt = 'Generate one reusable HYBRID workflow from the captured browser session and network log. ';
    prompt += 'Return ONLY one JSON object inside a ```json fenced block. ';
    prompt += 'Use this exact schema: '; 
    prompt += '{"tool":"save_workflow","workflow":{"name":"Short title","actions":[...]}}. ';
    prompt += 'Allowed action types: navigate, api_call, click, input, select, toggle, scroll, keypress. ';
    prompt += 'For api_call, you MUST use a provided skill_id. For UI actions, you MUST reuse selectors from the recorded actions below. ';
    prompt += 'Do not invent unsupported action types or missing skill IDs. Keep the workflow concise, deterministic, and production-ready. ';
    prompt += 'Prefer api_call for business operations found in the network log, then use UI actions only for navigation or page interaction that cannot be replaced by API calls.';
    prompt += 'The extension validates workflow reliability, so avoid selectors that would score as brittle.';

    if (context?.page) {
        prompt += `\n\nPage: ${context.page.title || ''} (${context.page.url || ''})`;
    }

    if (context?.networkSummary) {
        prompt += `\n\nNetwork summary: ${JSON.stringify(context.networkSummary, null, 2)}`;
    }

    if (context?.networkDigest?.length > 0) {
        prompt += `\n\nFull network digest across all captured requests:\n\`\`\`json\n${JSON.stringify(context.networkDigest, null, 2)}\n\`\`\``;
    }

    if (context?.networkLog?.length > 0) {
        prompt += `\n\nRepresentative captured request log${context.networkLogTruncated ? ' (truncated to the most recent requests)' : ''}:\n\`\`\`json\n${JSON.stringify(context.networkLog.slice(-40), null, 2)}\n\`\`\``;
    }

    if (context?.skills?.length > 0) {
        prompt += `\n\nDiscovered API skills:\n\`\`\`json\n${JSON.stringify(context.skills, null, 2)}\n\`\`\``;
    }

    if (context?.actions?.length > 0) {
        prompt += `\n\nRecorded UI actions with reusable selectors:\n\`\`\`json\n${JSON.stringify(context.actions, null, 2)}\n\`\`\``;
    }

    prompt += '\n\nWorkflow authoring rules:';
    prompt += '\n1. Start with navigate only if the workflow needs a known entry page.';
    prompt += '\n2. Prefer api_call steps whenever a skill clearly maps to the user intent in the network log.';
    prompt += '\n3. Use click/input/select/toggle only when there is no matching skill or a UI state change is required.';
    prompt += '\n4. If a later API step depends on an ID or token returned by an earlier API step, reference it with placeholders like {id}, {postId}, {conversationId} inside params or URLs.';
    prompt += '\n5. Do not include follow-up actions such as like/folder/save unless the dependency fields are present or can be produced by a previous step.';
    prompt += '\n6. Avoid brittle UI selectors that rely only on deep nth-child CSS or long XPath chains. Prefer selectors with text, aria, testId, id, or name if present.';
    prompt += '\n7. Do not add a final click step after API calls unless the recorded action shows a stable selector with text/testId/aria/id/name.';
    prompt += '\n8. Every step must be directly executable by the extension with the provided data.';
    prompt += '\n9. Output only the final JSON block with no extra commentary.';

    return prompt;
}

function buildGenerateAppPrompt(context) {
    let prompt = 'Based on the captured API skills, generate a standalone HTML app that uses these APIs. ';
    prompt += 'Output a single HTML file with embedded CSS and JavaScript. Use fetch() to call APIs. ';
    prompt += 'Make it look premium with dark mode. ';
    if (context?.skills?.length > 0) {
        prompt += `\n\nAvailable API skills:\n${context.skills.map(s =>
            `${s.method} ${s.url_template}\nParams: ${JSON.stringify(s.body_params || s.query_params || {})}\nAuth: ${s.auth_required}`
        ).join('\n\n')}`;
    }
    return prompt;
}

// ── Skill Cards ──

function renderSkillCards(skills) {
    const section = document.getElementById('skill-cards-section');
    const list = document.getElementById('skill-cards-list');
    const count = document.getElementById('skill-cards-count');
    if (!section || !list) return;

    section.classList.toggle('hidden', skills.length === 0);
    if (count) count.textContent = skills.length;
    list.innerHTML = '';

    for (const skill of skills.slice(0, 20)) {
        const card = document.createElement('div');
        card.className = 'skill-card';

        const methodClass = `method-${skill.method.toLowerCase()}`;
        card.innerHTML = `
            <span class="skill-method ${methodClass}">${skill.method}</span>
            <div class="skill-info">
                <div class="skill-name">${escapeHtml(skill.name)}</div>
                <div class="skill-desc">${escapeHtml(skill.description || '')}</div>
            </div>
            ${skill.auth_required ? '<span class="skill-auth">🔒</span>' : ''}
            <button class="skill-exec-btn" data-skill-id="${skill.id}">▶ Run</button>
        `;

        // Execute button
        card.querySelector('.skill-exec-btn')?.addEventListener('click', async () => {
            await executeSkillFromCard(skill);
        });

        list.appendChild(card);
    }
}

async function executeSkillFromCard(skill) {
    const chat = document.getElementById('ai-chat');
    const empty = chat?.querySelector('.empty-state');
    if (empty) empty.remove();

    appendChatMessage('user', `▶ Execute: ${skill.name}`);

    const result = await sendMessage({
        type: 'EXECUTE_SKILL',
        data: { skillId: skill.id }
    });

    if (result?.success) {
        const msg = document.createElement('div');
        msg.className = 'chat-msg assistant';
        msg.innerHTML = `✅ <strong>${skill.name}</strong> — ${result.timing}ms
            <div class="api-response success">${escapeHtml(JSON.stringify(result.data, null, 2).substring(0, 2000))}</div>`;
        chat.appendChild(msg);
    } else {
        const msg = document.createElement('div');
        msg.className = 'chat-msg assistant';
        msg.innerHTML = `❌ <strong>${skill.name}</strong> failed
            <div class="api-response error">${escapeHtml(result?.error || 'Unknown error')}</div>`;
        chat.appendChild(msg);
    }
    chat.scrollTop = chat.scrollHeight;
}

function syncAIContext(context) {
    if (!context) return;
    lastAIContext = context;
    if (Array.isArray(context.skills)) {
        discoveredSkills = context.skills;
        renderSkillCards(discoveredSkills);
    }
    updateSessionInfo(context);
}

function updateSessionInfo(context = lastAIContext) {
    const info = document.getElementById('session-info');
    if (!info) return;
    info.classList.remove('hidden');
    document.getElementById('session-actions-count').textContent = context?.actions?.length ?? liveActions.length ?? 0;
    document.getElementById('session-skills-count').textContent = discoveredSkills.length;
    document.getElementById('session-network-count').textContent = context?.networkCount ?? allRequests.length;
}

async function loadAIProviderStatus() {
    const active = await sendMessage({ type: 'AI_GET_ACTIVE' });
    if (active?.name) {
        const select = document.getElementById('ai-provider');
        if (select) select.value = active.name;
        updateAIStatus(active.name);

        // Re-check status after proactive session extraction may have completed
        setTimeout(() => updateAIStatus(active.name), 8000);
    }
}

async function updateAIStatus(providerName) {
    const status = await sendMessage({ type: 'AI_GET_STATUS', data: { provider: providerName } });
    const statusEl = document.getElementById('ai-status');
    if (statusEl && status) {
        const icon = status.available ? '🟢' : '⚪';
        statusEl.textContent = `${icon} ${status.info || 'Unknown'}`;
    }
}

async function sendAIMessage() {
    const input = document.getElementById('ai-input');
    const chat = document.getElementById('ai-chat');
    if (!input || !chat) return;

    const text = input.value.trim();
    if (!text) return;

    await sendAIMessageWithPrompt(text);
}

async function sendAIMessageWithPrompt(text, label, contextOverride = null) {
    const chat = document.getElementById('ai-chat');
    const input = document.getElementById('ai-input');
    if (!chat) return;

    // Remove empty state
    const empty = chat.querySelector('.empty-state');
    if (empty) empty.remove();

    // Add user message
    appendChatMessage('user', label || text);
    if (input) input.value = '';

    // Create streaming assistant message
    const assistantMsg = document.createElement('div');
    assistantMsg.className = 'chat-msg assistant';
    assistantMsg.dataset.streaming = 'true';
    assistantMsg.textContent = '⏳ ...';
    chat.appendChild(assistantMsg);
    chat.scrollTop = chat.scrollHeight;

    // Build rich system prompt with context
    const context = contextOverride || await sendMessage({ type: 'BUILD_AI_CONTEXT' });
    if (context) syncAIContext(context);
    const systemPrompt = buildSmartSystemPrompt(context || lastAIContext);

    // Send to AI provider
    const result = await sendMessage({
        type: 'AI_SEND_PROMPT',
        data: { prompt: text, systemPrompt }
    });

    assistantMsg.dataset.streaming = 'false';

    if (result?.error) {
        assistantMsg.textContent = `❌ ${result.error}`;
        assistantMsg.style.borderColor = 'var(--error)';
    } else if (result?.text) {
        // Parse for tool-use commands
        const parsed = parseToolUse(result.text);
        if (parsed.hasTools) {
            assistantMsg.innerHTML = parsed.html;
            // Execute any tool commands
            for (const tool of parsed.tools) {
                await executeToolCommand(tool, chat);
            }
        } else {
            assistantMsg.textContent = result.text;
        }
        if (result.model) {
            const modelTag = document.createElement('span');
            modelTag.style.cssText = 'display:block;font-size:9px;color:var(--text-muted);margin-top:4px;';
            modelTag.textContent = `— ${result.model}`;
            assistantMsg.appendChild(modelTag);
        }
    } else {
        assistantMsg.textContent = '(no response)';
    }
    chat.scrollTop = chat.scrollHeight;
}

function buildSmartSystemPrompt(context = lastAIContext) {
    const domain = context?.page?.url
        ? (() => {
            try { return new URL(context.page.url).hostname; } catch { return 'unknown'; }
        })()
        : (allRequests.length > 0 ? (() => {
            try { return new URL(allRequests[allRequests.length - 1].url).hostname; } catch { return 'unknown'; }
        })() : 'this website');

    let prompt = `You are a Web Automation expert embedded in a Chrome extension called WAT (Web Automation Toolkit).
You are currently analyzing the website: ${domain}

IMPORTANT RULES:
- When the user asks about APIs or skills, analyze the SPECIFIC captured APIs listed below. Do NOT give generic API theory.
- Be specific: mention endpoint names, URLs, methods, parameters.
- If asked to explain APIs, explain what each one DOES on this specific website (e.g., "Save Assets Gallery" saves generated images to your gallery).
- When asked to build a workflow, reason over the full captured network digest and recent request log, not just a few recent actions.
- For workflow output, prefer existing API skills over UI steps when possible.
- Answer in the user's language (Vietnamese if they write Vietnamese).
- Be concise and actionable.
`;

    // Inject discovered skills with FULL detail
    const skills = Array.isArray(context?.skills) ? context.skills : discoveredSkills;
    if (skills.length > 0) {
        prompt += `\n## Discovered API Skills from ${domain} (${skills.length} total)\n`;
        for (const s of skills.slice(0, 20)) {
            prompt += `\n### [${s.id}] ${s.method} ${s.name}`;
            prompt += `\n- URL: ${s.url_template}`;
            prompt += `\n- Description: ${s.description}`;
            if (s.query_params) prompt += `\n- Query params: ${JSON.stringify(s.query_params)}`;
            if (s.body_params) prompt += `\n- Body params: ${JSON.stringify(s.body_params)}`;
            prompt += `\n- Auth required: ${s.auth_required ? 'Yes' : 'No'}`;
            if (s.status_code) prompt += `\n- Status: ${s.status_code}`;
            prompt += '\n';
        }
    }

    // Inject user actions context
    const actions = Array.isArray(context?.actions) && context.actions.length > 0 ? context.actions : liveActions;
    if (actions.length > 0) {
        prompt += `\n## User Actions (${actions.length} total, showing last 10)\n`;
        for (const a of actions.slice(-10)) {
            const desc = a.type === 'click' ? `Click "${a.text || a.tagName || ''}"` :
                         a.type === 'input' ? `Input: ${a.tagName}[${a.inputType}]` :
                         a.type === 'navigate' ? `Navigate: ${a.url}` :
                         `${a.type}`;
            prompt += `- ${desc}\n`;
        }
    }

    if (context?.networkSummary) {
        prompt += `\n## Network Summary\n${JSON.stringify(context.networkSummary, null, 2)}\n`;
    }

    if (context?.networkDigest?.length > 0) {
        prompt += `\n## Full Network Digest\n${JSON.stringify(context.networkDigest, null, 2)}\n`;
    }

    if (context?.networkLog?.length > 0) {
        prompt += `\n## Captured Request Samples\n${JSON.stringify(context.networkLog.slice(-20), null, 2)}\n`;
    }

    prompt += `\n## Tool Commands (output as JSON when user asks to execute)\n`;
    prompt += `- Execute API: {"tool":"call_api","skill_id":"...","params":{}}\n`;
    prompt += `- Save Workflow: {"tool":"save_workflow","workflow":{"name":"...","actions":[...]}}\n`;
    prompt += `- Generate App: wrap code in \`\`\`html ... \`\`\` blocks\n`;

    return prompt;
}

// ── Tool-Use Parsing ──

function parseToolUse(text) {
    const tools = extractToolCommands(text);
    const hasTools = tools.length > 0;

    // Build HTML with tool commands highlighted
    let html = escapeHtml(text);
    if (hasTools) {
        for (const t of tools) {
            const original = t.__raw || JSON.stringify(t);
            html = html.replace(
                escapeHtml(original),
                `<span style="color:var(--accent);font-family:var(--font-mono);font-size:10px;">🔧 ${t.tool}: ${t.skill_id || t.workflow?.name || t.name || ''}</span>`
            );
        }
    }

    html = html.replace(/\n/g, '<br>');

    return { hasTools, tools, html };
}

function extractToolCommands(text) {
    const commands = [];
    const seen = new Set();

    const fencedBlocks = Array.from(text.matchAll(/```json\s*([\s\S]*?)```/gi));
    for (const match of fencedBlocks) {
        collectToolCommands(match[1], match[0], commands, seen);
    }

    if (commands.length > 0) return commands;

    for (const candidate of extractBalancedJsonCandidates(text)) {
        collectToolCommands(candidate, candidate, commands, seen);
    }

    return commands;
}

function collectToolCommands(rawJson, rawText, commands, seen) {
    try {
        const parsed = JSON.parse(rawJson.trim());
        const items = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of items) {
            if (!item || typeof item !== 'object' || !item.tool) continue;
            const fingerprint = JSON.stringify(item);
            if (seen.has(fingerprint)) continue;
            seen.add(fingerprint);
            commands.push({ ...item, __raw: rawText.trim() });
        }
    } catch {
        // Ignore invalid fragments.
    }
}

function extractBalancedJsonCandidates(text) {
    const results = [];
    let start = -1;
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];

        if (inString) {
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }

        if (ch === '"') {
            inString = true;
            continue;
        }

        if (ch === '{') {
            if (depth === 0) start = i;
            depth++;
        } else if (ch === '}') {
            depth--;
            if (depth === 0 && start >= 0) {
                results.push(text.slice(start, i + 1));
                start = -1;
            }
        }
    }

    return results;
}

async function executeToolCommand(cmd, chat) {
    switch (cmd.tool) {
        case 'call_api': {
            const result = await sendMessage({
                type: 'EXECUTE_SKILL',
                data: { skillId: cmd.skill_id, params: cmd.params || {} }
            });
            const msg = document.createElement('div');
            msg.className = 'chat-msg assistant';
            if (result?.success) {
                msg.innerHTML = `✅ API call successful (${result.timing}ms)
                    <div class="api-response success">${escapeHtml(JSON.stringify(result.data, null, 2).substring(0, 1500))}</div>`;
            } else {
                msg.innerHTML = `❌ API call failed
                    <div class="api-response error">${escapeHtml(result?.error || 'Unknown error')}</div>`;
            }
            chat.appendChild(msg);
            chat.scrollTop = chat.scrollHeight;
            break;
        }

        case 'save_workflow': {
            const workflow = cmd.workflow || (cmd.name && (cmd.actions || cmd.steps)
                ? { name: cmd.name, actions: cmd.actions || cmd.steps }
                : null);
            if (!workflow) break;

            const preview = await sendMessage({
                type: 'PREVIEW_WORKFLOW_FROM_AI',
                data: { workflow },
            });

            const msg = document.createElement('div');
            msg.className = 'chat-msg assistant';

            if (preview?.workflow) {
                renderWorkflowDraftCard(msg, preview, chat);
            } else {
                msg.innerHTML = `❌ <strong>Workflow save failed</strong>
                    <div class="api-response error">${escapeHtml(preview?.error || 'Unknown error')}</div>
                    ${preview?.validation ? `<div class="api-response error">${escapeHtml(formatValidationDetails(preview.validation))}</div>` : ''}`;
            }

            chat.appendChild(msg);
            chat.scrollTop = chat.scrollHeight;
            break;
        }
    }
}

function renderWorkflowDraftCard(container, preview, chat) {
    const validation = preview.validation || {};
    const existing = preview.existingWorkflow;
    const diff = preview.diff;
    const canApprove = !!validation.valid;

    container.innerHTML = `
        <div class="workflow-card draft">
            <div class="wf-title">🧠 Draft Workflow: ${escapeHtml(preview.workflow.name || 'Untitled workflow')}</div>
            <div class="wf-step">Validation: ${escapeHtml(validation.status || 'unknown')} • score ${escapeHtml(String(validation.reliabilityScore || 0))}/100</div>
            <div class="wf-step">Issues: ${escapeHtml(String(validation.blockingIssues || 0))} blocking • ${escapeHtml(String(validation.warningCount || 0))} warnings</div>
            ${validation.autoRepair?.repairedCount ? `<div class="wf-step">Auto-repair ready: ${escapeHtml(String(validation.autoRepair.repairedCount))} selector(s) can be repaired during validation</div>` : ''}
            ${existing ? `<div class="wf-step">Diff target: existing workflow "${escapeHtml(existing.name)}" (${existing.actionCount} actions)</div>` : '<div class="wf-step">Diff target: new workflow</div>'}
            ${renderWorkflowDiff(diff)}
            <div class="wf-steps-list">
                ${(preview.workflow.actions || []).map((step, i) => `<div class="wf-step">${i + 1}. ${escapeHtml(describeWorkflowAction(step))}</div>`).join('')}
            </div>
            ${validation.actions?.length ? `<div class="wf-validation-detail">${escapeHtml(formatValidationDetails(validation) || '')}</div>` : ''}
            <div class="code-actions draft-actions">
                ${existing ? `<button class="code-action-btn" data-action="replace" ${canApprove ? '' : 'disabled'}>Approve Replace</button>` : ''}
                <button class="code-action-btn" data-action="save-copy" ${canApprove ? '' : 'disabled'}>${existing ? 'Save Copy' : 'Approve Save'}</button>
                <button class="code-action-btn" data-action="discard">Discard</button>
            </div>
        </div>`;

    const saveCopyBtn = container.querySelector('[data-action="save-copy"]');
    const replaceBtn = container.querySelector('[data-action="replace"]');
    const discardBtn = container.querySelector('[data-action="discard"]');

    saveCopyBtn?.addEventListener('click', async () => {
        await persistWorkflowDraft(container, chat, preview, null);
    });
    replaceBtn?.addEventListener('click', async () => {
        await persistWorkflowDraft(container, chat, preview, existing?.id || null);
    });
    discardBtn?.addEventListener('click', () => {
        container.innerHTML = `<div class="workflow-card"><div class="wf-title">🚫 Draft discarded</div><div class="wf-step">${escapeHtml(preview.workflow.name || 'Workflow')}</div></div>`;
    });
}

async function persistWorkflowDraft(container, chat, preview, replaceExistingId = null) {
    const actionButtons = container.querySelectorAll('.code-action-btn');
    actionButtons.forEach(button => { button.disabled = true; });

    const result = await sendMessage({
        type: 'SAVE_WORKFLOW_FROM_AI',
        data: {
            workflow: preview.workflow,
            replaceExistingId,
        },
    });

    if (result?.success && result.workflow) {
        container.innerHTML = `<div class="workflow-card">
            <div class="wf-title">✅ Workflow ${replaceExistingId ? 'updated' : 'saved'}: ${escapeHtml(result.workflow.name)}</div>
            ${result.workflow.metadata?.validation ? `<div class="wf-step">Validation: ${escapeHtml(result.workflow.metadata.validation.status)} • score ${escapeHtml(String(result.workflow.metadata.validation.reliabilityScore || 0))}/100</div>` : ''}
            ${(result.workflow.actions || []).map((step, i) => `<div class="wf-step">${i + 1}. ${escapeHtml(describeWorkflowAction(step))}</div>`).join('')}
        </div>`;
        await loadWorkflows();
    } else {
        container.innerHTML = `❌ <strong>Workflow save failed</strong>
            <div class="api-response error">${escapeHtml(result?.error || 'Unknown error')}</div>
            ${result?.validation ? `<div class="api-response error">${escapeHtml(formatValidationDetails(result.validation))}</div>` : ''}`;
    }

    chat.scrollTop = chat.scrollHeight;
}

function renderWorkflowDiff(diff) {
    if (!diff) return '';
    const headline = diff.mode === 'update'
        ? `Changed ${diff.changed}, added ${diff.added}, removed ${diff.removed}, unchanged ${diff.unchanged}`
        : `New workflow with ${diff.added || diff.changes?.length || 0} proposed step(s)`;

    return `<div class="workflow-diff">
        <div class="workflow-diff-head">Diff: ${escapeHtml(headline)}</div>
        ${(diff.changes || []).slice(0, 8).map((change) => {
            const label = change.status.toUpperCase();
            const body = change.status === 'added'
                ? `+ ${change.after || ''}`
                : change.status === 'removed'
                    ? `- ${change.before || ''}`
                    : change.status === 'changed'
                        ? `${change.before || ''} → ${change.after || ''}`
                        : `${change.after || change.before || ''}`;
            return `<div class="workflow-diff-row ${escapeHtml(change.status)}"><span>${label}</span>${escapeHtml(body)}</div>`;
        }).join('')}
    </div>`;
}

function appendChatMessage(role, text) {
    const chat = document.getElementById('ai-chat');
    if (!chat) return;

    const msg = document.createElement('div');
    msg.className = `chat-msg ${role}`;
    msg.style.whiteSpace = 'pre-wrap';
    msg.textContent = text;
    chat.appendChild(msg);
    chat.scrollTop = chat.scrollHeight;
}

function formatValidationMessage(workflowName, validation) {
    return `🧪 Validation for "${workflowName}": ${validation.status} (${validation.reliabilityScore || 0}/100) • ` +
        `${validation.blockingIssues || 0} blocking • ${validation.warningCount || 0} warnings` +
        (validation.autoRepair?.repairedCount ? ` • auto-repaired ${validation.autoRepair.repairedCount}` : '') +
        (validation.actions?.length ? `\n${formatValidationDetails(validation)}` : '');
}

function formatValidationDetails(validation) {
    const actionIssues = (validation.actions || [])
        .filter(action => (action.errors?.length || 0) + (action.warnings?.length || 0) > 0)
        .slice(0, 5)
        .map(action => {
            const issues = [...(action.errors || []), ...(action.warnings || [])].join('; ');
            return `Step ${action.step} (${action.type}): ${issues}`;
        });

    const repairs = (validation.autoRepair?.details || []).slice(0, 3).map((detail) => {
        if (detail.matchedBy) {
            return `Auto-repair step ${detail.step}: matched by ${detail.matchedBy}${detail.text ? ` (${detail.text})` : ''}`;
        }
        return `Auto-repair step ${detail.step}: ${detail.reason || 'No repair available'}`;
    });

    return [...actionIssues, ...repairs].join('\n');
}

function formatReplayMessage(workflowName, result) {
    const failures = (result?.stepResults || []).filter(step => !step.success).slice(0, 3);
    let message = `▶ Replayed workflow "${workflowName}" (${result?.steps || 0} steps, ${result?.errors || 0} errors)`;
    if (result?.validation?.autoRepair?.repairedCount) {
        message += `\nAuto-repaired ${result.validation.autoRepair.repairedCount} selector(s) before replay.`;
    }
    if (failures.length > 0) {
        message += `\n${failures.map(step => `• Step ${step.step} ${step.type}: ${step.error}`).join('\n')}`;
    }
    return message;
}

function renderFailureSummary(failures = []) {
    if (!failures.length) return '';
    return failures.slice(0, 2)
        .map(failure => `<div class="workflow-failure">Step ${failure.step}: ${escapeHtml(failure.error || 'Failed')}</div>`)
        .join('');
}

function renderRunHistoryPreview(history = []) {
    if (!history.length) return '';
    return `<div class="workflow-history">
        ${history.slice(0, 3).map((run) => `<div class="workflow-history-item ${run.success ? 'success' : 'error'}">
            <div class="workflow-history-head">${run.success ? 'Success' : `${run.errors} error(s)`} • ${run.steps || 0} steps • ${Math.round((run.duration || 0) / 10) / 100}s • ${formatRelativeTime(run.completedAt)}</div>
            ${renderFailureSummary(run.failures || [])}
        </div>`).join('')}
    </div>`;
}

// ============================================================================
// UTILITIES
// ============================================================================

function escapeHtml(text) {
    if (!text) return '';
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function describeWorkflowAction(action) {
    switch (action?.type) {
        case 'navigate':
            return `navigate -> ${action.url || ''}`;
        case 'api_call':
            return `api_call -> ${action.skillName || action.skill_id || 'skill'}`;
        case 'click':
            return `click -> ${action.selectors?.css || action.selectors?.text || 'element'}`;
        case 'input':
            return `input -> ${action.selectors?.css || action.selectors?.name || 'field'}`;
        case 'select':
            return `select -> ${action.selectors?.css || action.selectors?.name || 'field'}`;
        case 'toggle':
            return `toggle -> ${action.selectors?.css || action.selectors?.name || 'control'}`;
        case 'scroll':
            return `scroll -> ${action.scrollY || 0}`;
        case 'keypress':
            return `keypress -> ${action.key || 'Enter'}`;
        default:
            return action?.type || 'action';
    }
}

function formatRelativeTime(timestamp) {
    if (!timestamp) return 'unknown time';
    const diff = Date.now() - timestamp;
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return `${Math.round(diff / 60000)}m ago`;
    if (diff < 86400000) return `${Math.round(diff / 3600000)}h ago`;
    return `${Math.round(diff / 86400000)}d ago`;
}

async function sendMessage(message) {
    return new Promise((resolve) => {
        chrome.runtime.sendMessage(message, (response) => {
            if (chrome.runtime.lastError) {
                console.warn('[WAT-UI] Message error:', chrome.runtime.lastError.message);
                resolve(null);
            } else {
                resolve(response);
            }
        });
    });
}
