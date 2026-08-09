/**
 * Web Automation Toolkit — Background Service Worker
 * =====================================================
 * Central hub: message routing, network capture coordination,
 * workflow orchestration, AI provider management.
 */

import { networkInspector } from './core/network-inspector.js';
import { extractEndpoints, getTrafficSummary, groupByDomain } from './core/api-analyzer.js';
import { enrichEndpoints } from './core/platform-matcher.js';
import { interceptTraffic } from './core/cdp-interceptor.js';
import { trajectoryLogger } from './agent/trajectory-logger.js';
import { workflowEngine } from './recorder/workflow-engine.js';
import { extractSkills } from './core/api-skill-extractor.js';
import { executeSkill, executeSkillInTab, getSkillCookies, extractAuthHeaders, executeBatch } from './core/api-executor.js';
import { validateWorkflowDefinition } from './core/workflow-validator.js';

// AI Providers
import { providerManager } from './core/provider-manager.js';
import { GeminiWebProvider } from './core/providers/gemini-web-provider.js';
import { GeminiAPIProvider } from './core/providers/gemini-api-provider.js';
import { GeminiCLIProvider } from './core/providers/gemini-cli-provider.js';
import { OpenAIProvider } from './core/providers/openai-provider.js';
import { OpenRouterProvider } from './core/providers/openrouter-provider.js';
import { codexAuth } from './core/providers/codex-auth.js';
import { geminiCLIAuth } from './core/providers/gemini-cli-auth.js';

// ============================================================================
// INITIALIZATION
// ============================================================================

// Register all AI providers (gemini-web is default)
providerManager.registerProvider('gemini-web', new GeminiWebProvider());
providerManager.registerProvider('gemini-api', new GeminiAPIProvider());
providerManager.registerProvider('gemini-cli', new GeminiCLIProvider());
providerManager.registerProvider('openai', new OpenAIProvider());
providerManager.registerProvider('openrouter', new OpenRouterProvider());

// Initialize providers + workflow engine
(async () => {
    await providerManager.init();
    await workflowEngine.init();
    console.log(`[WAT] ✅ Providers initialized: active=${providerManager.activeName}`);
})();

// Auto-start network capture
networkInspector.start();

// In-memory skill store
let extractedSkills = [];
let lastSessionSnapshot = null;
// In-memory action buffer (received from content scripts)
let actionBuffer = [];
const MAX_ACTION_BUFFER = 500;
const MAX_AI_NETWORK_LOGS = 120;
const MAX_AI_DIGEST_ITEMS = 40;
const MAX_AI_BODY_CHARS = 500;
const MAX_AI_HEADER_CHARS = 200;
const SENSITIVE_HEADER_KEYS = new Set([
    'authorization', 'cookie', 'set-cookie', 'x-csrf-token', 'x-xsrf-token',
    'x-api-key', 'api-key', 'session-id', 'x-session-id', 'x-auth-token'
]);
console.log('[WAT] 🚀 Web Automation Toolkit initialized');

// Enable side panel
chrome.sidePanel?.setOptions({ enabled: true });
// NOTE: action.onClicked won't fire because manifest has default_popup.
// Side panel is opened via popup.js "Open Side Panel" button instead.

// ============================================================================
// MESSAGE ROUTING
// ============================================================================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    handleMessage(message, sender).then(sendResponse).catch(err => {
        sendResponse({ error: err.message });
    });
    return true; // async response
});

async function handleMessage(message, sender) {
    const { type, action, data } = message;

    switch (type || action) {
        // ── Network Inspector ──
        case 'GET_NETWORK_REQUESTS':
            return {
                requests: networkInspector.getRequests(),
                isCapturing: networkInspector.isCapturing,
                count: networkInspector.requestCount
            };

        case 'CLEAR_NETWORK':
            networkInspector.clear();
            return { success: true };

        case 'TOGGLE_CAPTURE':
            if (networkInspector.isCapturing) networkInspector.stop();
            else networkInspector.start();
            return { isCapturing: networkInspector.isCapturing };

        case 'SET_FILTER_MODE':
            networkInspector.setFilterMode(data?.mode || 'api');
            return { success: true };

        // ── API Analysis ──
        case 'ANALYZE_ENDPOINTS':
            const requests = networkInspector.getRequests();
            let endpoints = extractEndpoints(requests);
            endpoints = enrichEndpoints(endpoints);
            return { endpoints, summary: getTrafficSummary(requests) };

        case 'GET_TRAFFIC_SUMMARY':
            return getTrafficSummary(networkInspector.getRequests());

        case 'GROUP_BY_DOMAIN':
            const eps = extractEndpoints(networkInspector.getRequests());
            return groupByDomain(eps);

        // ── CDP Deep Capture ──
        case 'CDP_INTERCEPT':
            return await interceptTraffic(data);

        // ── Trajectory Logger ──
        case 'START_TRAJECTORY':
            return { sessionId: trajectoryLogger.startSession(data) };

        case 'RECORD_STEP':
            return trajectoryLogger.recordStep(data);

        case 'END_TRAJECTORY':
            return trajectoryLogger.endSession(data?.summary);

        case 'GET_TRAJECTORIES':
            return trajectoryLogger.getSessions();

        // ── Live Session Actions (from content script auto-capture) ──
        case 'SESSION_ACTION': {
            // Store in background buffer
            if (message.action) {
                actionBuffer.push(message.action);
                if (actionBuffer.length > MAX_ACTION_BUFFER) actionBuffer.shift();
            }
            return { received: true, buffered: actionBuffer.length };
        }

        case 'CLEAR_SESSION': {
            actionBuffer = []; // Clear background buffer
            const [clearTab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (clearTab?.id) {
                try {
                    return await chrome.tabs.sendMessage(clearTab.id, { type: 'CLEAR_SESSION' });
                } catch (e) { return { success: true }; }
            }
            return { success: true };
        }

        // ── Workflow Engine ──
        case 'START_RECORDING':
            return forwardToContentScript(sender, message);

        case 'STOP_RECORDING': {
            const result = await forwardToContentScript(sender, message);
            const actionsToSave = Array.isArray(message.actions) && message.actions.length > 0
                ? message.actions
                : result?.actions;
            if (actionsToSave?.length && data?.saveName) {
                const validation = validateWorkflowDefinition({ name: data.saveName, actions: actionsToSave });
                await workflowEngine.createWorkflow(data.saveName, actionsToSave, { validation, source: 'recording' });
            }
            return result;
        }

        case 'GET_LIVE_SESSION': {
            // Try to get session from active tab's content script
            const [sessionTab] = await chrome.tabs.query({ active: true, currentWindow: true });
            let sessionData = { actions: [], mutationLog: [], snapshot: null };
            if (sessionTab?.id) {
                try {
                    sessionData = await chrome.tabs.sendMessage(sessionTab.id, { type: 'GET_SESSION' });
                } catch (e) {
                    // Content script not available on this tab
                }
            }
            // Merge: prefer content script data, fall back to background buffer
            const actions = sessionData?.actions?.length > 0 ? sessionData.actions : actionBuffer;
            return {
                ...sessionData,
                actions,
                actionCount: actions.length,
                bufferCount: actionBuffer.length,
            };
        }

        case 'GET_ACTION_BUFFER':
            return { actions: actionBuffer, count: actionBuffer.length };

        case 'CLEAR_ACTION_BUFFER':
            actionBuffer = [];
            return { success: true };

        case 'LIST_WORKFLOWS':
            return workflowEngine.listWorkflows();

        case 'GET_WORKFLOW':
            return workflowEngine.getWorkflow(data?.id);

        case 'VALIDATE_WORKFLOW': {
            const [validateTab] = await chrome.tabs.query({ active: true, currentWindow: true });
            return {
                validation: await workflowEngine.validateWorkflow(data?.id, validateTab?.id || null),
            };
        }

        case 'DELETE_WORKFLOW':
            return { success: await workflowEngine.deleteWorkflow(data?.id) };

        case 'REPLAY_WORKFLOW': {
            const [replayTab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (!replayTab?.id) return { error: 'No active tab' };
            return await workflowEngine.replayWorkflow(data?.id, replayTab.id, {
                speed: data?.speed || 1.0,
            });
        }

        case 'EXPORT_WORKFLOW':
            return { json: workflowEngine.exportAsJSON(data?.id) };

        case 'IMPORT_WORKFLOW':
            return await workflowEngine.importFromJSON(data?.json);

        case 'PREVIEW_WORKFLOW_FROM_AI': {
            const normalized = normalizeAIWorkflow(data?.workflow || data || {});
            if (normalized.actions.length === 0) {
                return { error: 'AI workflow did not contain any valid actions' };
            }

            const validation = validateWorkflowDefinition({ name: normalized.name, actions: normalized.actions });
            const existingWorkflow = workflowEngine.findWorkflowByName(normalized.name);
            return {
                workflow: normalized,
                validation,
                existingWorkflow: existingWorkflow ? summarizeWorkflowForPreview(existingWorkflow) : null,
                diff: buildWorkflowDiff(existingWorkflow, normalized),
            };
        }

        case 'SAVE_WORKFLOW_FROM_AI': {
            const normalized = normalizeAIWorkflow(data?.workflow || data || {});
            const validation = validateWorkflowDefinition({ name: normalized.name, actions: normalized.actions });
            if (normalized.actions.length === 0) {
                return { error: 'AI workflow did not contain any valid actions' };
            }
            if (!validation.valid) {
                return {
                    error: `Workflow has ${validation.blockingIssues} blocking validation issue(s)`,
                    validation,
                };
            }

            const metadata = {
                validation,
                source: 'ai',
                workflowType: 'hybrid',
                generatedFrom: 'network-log',
                networkCount: networkInspector.requestCount,
                skillCount: extractedSkills.length,
            };
            const saved = data?.replaceExistingId
                ? await workflowEngine.updateWorkflow(data.replaceExistingId, {
                    name: normalized.name,
                    actions: normalized.actions,
                    metadata,
                })
                : await workflowEngine.createWorkflow(normalized.name, normalized.actions, metadata);

            return { success: true, workflow: saved, replaced: !!data?.replaceExistingId };
        }

        // ── AI Provider Management ──
        case 'AI_LIST_PROVIDERS':
            return await providerManager.listProviders();

        case 'AI_SET_ACTIVE':
            providerManager.setActive(data?.provider);
            return providerManager.getActive();

        case 'AI_GET_ACTIVE':
            return providerManager.getActive();

        case 'AI_UPDATE_CONFIG':
            await providerManager.updateProviderConfig(data?.provider, data?.config || {});
            return { success: true };

        case 'AI_GET_MODELS': {
            const prov = providerManager.getProvider(data?.provider || providerManager.activeName);
            return prov ? prov.getModels() : [];
        }

        case 'AI_SEND_PROMPT': {
            const activeProvider = providerManager.activeProvider;
            if (!activeProvider) return { error: 'No active AI provider' };
            try {
                const response = await activeProvider.sendPrompt(data?.prompt || '', {
                    systemPrompt: data?.systemPrompt,
                    onChunk: (chunk) => {
                        chrome.runtime.sendMessage({
                            type: 'AI_STREAM_CHUNK', chunk
                        }).catch(() => {});
                    },
                });
                return { text: response.text, model: response.model, metadata: response.metadata, usage: response.usage };
            } catch (e) {
                return { error: e.message };
            }
        }

        case 'AI_GET_STATUS': {
            const provider = providerManager.getProvider(data?.provider || providerManager.activeName);
            return provider ? await provider.getStatus() : { error: 'Provider not found' };
        }

        // ── Codex Device Login ──
        case 'CODEX_START_LOGIN': {
            try {
                await codexAuth.init();
                const loginInfo = await codexAuth.startDeviceLogin();
                return loginInfo;
            } catch (e) {
                return { error: e.message };
            }
        }

        case 'CODEX_POLL_LOGIN': {
            try {
                const result = await codexAuth.pollForAuthorization();
                return result;
            } catch (e) {
                return { error: e.message };
            }
        }

        case 'CODEX_CANCEL_LOGIN':
            codexAuth.cancelLogin();
            return { success: true };

        case 'CODEX_LOAD_AUTH':
            try { codexAuth.loadFromAuthData(data); return { success: true, info: codexAuth.getInfo() }; }
            catch (e) { return { error: e.message }; }

        case 'CODEX_GET_INFO':
            await codexAuth.init();
            return codexAuth.getInfo();

        // ── Gemini CLI Auth ──
        case 'GEMINI_CLI_LOAD_TOKENS':
            await geminiCLIAuth.init();
            geminiCLIAuth.loadTokens(data);
            return { success: true, info: geminiCLIAuth.getInfo() };

        case 'GEMINI_CLI_GET_INFO':
            await geminiCLIAuth.init();
            return geminiCLIAuth.getInfo();

        // ── Side Panel ──
        case 'OPEN_SIDEPANEL': {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tab) chrome.sidePanel.open({ windowId: tab.windowId });
            return { success: true };
        }

        // ── API Skill Extraction + Execution ──
        case 'EXTRACT_SKILLS': {
            const rawRequests = networkInspector.getRequests();
            const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
            const context = {
                url: activeTab?.url || '',
                domain: activeTab?.url ? new URL(activeTab.url).hostname : '',
                platform: data?.platform || '',
            };
            extractedSkills = extractSkills(rawRequests, context);
            return { skills: extractedSkills, count: extractedSkills.length };
        }

        case 'GET_SKILLS':
            return { skills: extractedSkills, count: extractedSkills.length };

        case 'EXECUTE_SKILL': {
            const skill = extractedSkills.find(s => s.id === data?.skillId);
            if (!skill) return { error: `Skill not found: ${data?.skillId}` };

            const authHeaders = getSkillAuthHeaders(skill, networkInspector.getRequests());
            const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
            const canUseTabContext = shouldExecuteSkillInTab(activeTab?.url, skill.url_template);

            const result = canUseTabContext && activeTab?.id
                ? await executeSkillInTab(activeTab.id, skill, data?.params || {}, {
                    authHeaders,
                    timeout: data?.timeout || 30000,
                    raw: data?.raw || false,
                })
                : await executeSkill(skill, data?.params || {}, {
                    cookies: await getSkillCookies(skill),
                    authHeaders,
                    timeout: data?.timeout || 30000,
                    raw: data?.raw || false,
                });
            return result;
        }

        case 'EXECUTE_SKILL_DIRECT': {
            // Execute a skill object directly (not from store)
            const directSkill = data?.skill;
            if (!directSkill) return { error: 'No skill provided' };
            const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
            const directAuthHeaders = getSkillAuthHeaders(directSkill, networkInspector.getRequests());
            if (activeTab?.id && shouldExecuteSkillInTab(activeTab.url, directSkill.url_template)) {
                return await executeSkillInTab(activeTab.id, directSkill, data?.params || {}, {
                    authHeaders: directAuthHeaders,
                    timeout: data?.timeout || 30000,
                    raw: data?.raw || false,
                });
            }
            const directCookies = directSkill.auth_required ? await getSkillCookies(directSkill) : [];
            return await executeSkill(directSkill, data?.params || {}, {
                cookies: directCookies,
                authHeaders: directAuthHeaders,
                timeout: data?.timeout || 30000,
                raw: data?.raw || false,
            });
        }

        case 'EXECUTE_BATCH': {
            const steps = (data?.steps || []).map(step => ({
                skill: extractedSkills.find(s => s.id === step.skillId) || step.skill,
                params: step.params || {},
            })).filter(s => s.skill);
            if (steps.length === 0) return { error: 'No valid steps' };
            return { results: await executeBatch(steps, { continueOnError: data?.continueOnError }) };
        }

        case 'GET_SESSION': {
            const [sessionTab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (!sessionTab?.id) return { error: 'No active tab' };
            const sessionData = await forwardToContentScript(null, { type: 'GET_SESSION' });
            lastSessionSnapshot = {
                ...sessionData,
                network: networkInspector.getRequests().slice(-50),
                skills: extractedSkills,
            };
            return lastSessionSnapshot;
        }

        case 'BUILD_AI_CONTEXT': {
            // Build rich context for AI system prompt
            const [ctxTab] = await chrome.tabs.query({ active: true, currentWindow: true });
            const networkRequests = networkInspector.getRequests();
            const context2 = {
                url: ctxTab?.url || '',
                domain: ctxTab?.url ? new URL(ctxTab.url).hostname : '',
            };
            // Auto-extract skills if not already done
            if (extractedSkills.length === 0 && networkRequests.length > 0) {
                extractedSkills = extractSkills(networkRequests, context2);
            }
            // Get DOM session from content script
            let domSession = null;
            if (ctxTab?.id) {
                try {
                    domSession = await new Promise((resolve) => {
                        chrome.tabs.sendMessage(ctxTab.id, { type: 'GET_SESSION' }, (resp) => {
                            resolve(chrome.runtime.lastError ? null : resp);
                        });
                    });
                } catch { /* content script not ready */ }
            }
            const networkSummary = getTrafficSummary(networkRequests);
            const networkLog = networkRequests.slice(-MAX_AI_NETWORK_LOGS).map(sanitizeRequestForAI);
            const networkDigest = buildNetworkDigest(networkRequests);
            return {
                page: {
                    url: ctxTab?.url || '',
                    title: ctxTab?.title || '',
                },
                skills: extractedSkills.map(s => ({
                    id: s.id,
                    name: s.name,
                    description: s.description,
                    method: s.method,
                    url_template: s.url_template,
                    auth_required: s.auth_required,
                    body_params: s.body_params,
                    query_params: s.query_params,
                })),
                actions: domSession?.actions?.slice(-25) || [],
                snapshot: domSession?.snapshot || null,
                networkCount: networkRequests.length,
                skillCount: extractedSkills.length,
                networkSummary,
                networkDigest,
                networkLog,
                networkLogTruncated: networkRequests.length > MAX_AI_NETWORK_LOGS,
            };
        }

        // ── Health Check ──
        case 'PING':
            return { pong: true, version: chrome.runtime.getManifest().version };

        default:
            return { error: `Unknown message type: ${type || action}` };
    }
}

// Forward message to active tab's content script
async function forwardToContentScript(sender, message) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return { error: 'No active tab' };

    return new Promise((resolve) => {
        chrome.tabs.sendMessage(tab.id, message, (response) => {
            if (chrome.runtime.lastError) {
                resolve({ error: chrome.runtime.lastError.message });
            } else {
                resolve(response);
            }
        });
    });
}

function normalizeAIWorkflow(workflow) {
    const rawActions = Array.isArray(workflow?.actions)
        ? workflow.actions
        : Array.isArray(workflow?.steps)
            ? workflow.steps
            : [];
    const requests = networkInspector.getRequests();
    const actions = [];
    let fallbackElapsed = 0;

    for (const rawAction of rawActions) {
        if (!rawAction || typeof rawAction !== 'object') continue;

        const type = String(rawAction.type || rawAction.action || '').trim().toLowerCase();
        if (!type) continue;

        const elapsed = typeof rawAction.elapsed === 'number'
            ? rawAction.elapsed
            : (fallbackElapsed += 500);

        if (type === 'navigate') {
            const url = rawAction.url || rawAction.params?.url || workflow?.startUrl || '';
            if (!url) continue;
            actions.push({ type, url, elapsed, title: rawAction.title || '' });
            continue;
        }

        if (type === 'api_call') {
            const { skill, skillId } = resolveSkillReference(rawAction);
            if (!skill) continue;
            actions.push({
                type,
                skill_id: skillId,
                skillName: skill.name,
                skill: JSON.parse(JSON.stringify(skill)),
                params: rawAction.params || {},
                timeout: rawAction.timeout || 30000,
                raw: !!rawAction.raw,
                authHeaders: getSkillAuthHeaders(skill, requests),
                elapsed,
            });
            continue;
        }

        if (!['click', 'input', 'select', 'keypress', 'scroll', 'toggle'].includes(type)) {
            continue;
        }

        const selectors = normalizeSelectors(rawAction.selectors, rawAction.selector);
        if (type !== 'scroll' && !selectors) continue;

        const action = {
            type,
            selectors,
            elapsed,
            url: rawAction.url || workflow?.startUrl || '',
            text: rawAction.text || '',
            tagName: rawAction.tagName || '',
            role: rawAction.role || '',
            ariaLabel: rawAction.ariaLabel || '',
            id: rawAction.id || '',
            name: rawAction.name || '',
            label: rawAction.label || '',
            placeholder: rawAction.placeholder || '',
        };

        if (type === 'input' || type === 'select') {
            action.value = rawAction.value ?? rawAction.params?.value ?? '';
        }
        if (type === 'keypress') {
            action.key = rawAction.key || rawAction.params?.key || 'Enter';
            action.code = rawAction.code || rawAction.params?.code || '';
            action.ctrlKey = !!rawAction.ctrlKey;
            action.shiftKey = !!rawAction.shiftKey;
            action.altKey = !!rawAction.altKey;
            action.metaKey = !!rawAction.metaKey;
        }
        if (type === 'scroll') {
            action.scrollY = Number(rawAction.scrollY ?? rawAction.params?.scrollY ?? 0) || 0;
        }
        if (type === 'toggle') {
            action.checked = rawAction.checked ?? rawAction.params?.checked ?? true;
            action.inputType = rawAction.inputType || rawAction.params?.inputType || '';
        }

        actions.push(action);
    }

    return {
        name: normalizeWorkflowName(workflow?.name, actions),
        actions,
    };
}

function normalizeWorkflowName(name, actions) {
    if (typeof name === 'string' && name.trim()) {
        return name.trim().slice(0, 100);
    }
    const firstAction = actions[0];
    if (firstAction?.type === 'api_call' && firstAction.skillName) {
        return `AI ${firstAction.skillName}`;
    }
    if (firstAction?.type) {
        return `AI ${firstAction.type} workflow`;
    }
    return `AI Workflow ${new Date().toLocaleTimeString()}`;
}

function normalizeSelectors(selectors, fallbackSelector) {
    const input = selectors || fallbackSelector;
    if (!input) return null;
    if (typeof input === 'string') return { css: input };
    if (typeof input !== 'object') return null;

    const normalized = {};
    for (const key of ['testId', 'id', 'aria', 'name', 'css', 'xpath', 'shadow', 'text']) {
        if (typeof input[key] === 'string' && input[key].trim()) {
            normalized[key] = input[key].trim();
        }
    }
    return Object.keys(normalized).length > 0 ? normalized : null;
}

function resolveSkillReference(action) {
    if (action.skill && action.skill.url_template) {
        return {
            skill: action.skill,
            skillId: action.skill.id || action.skill_id || action.skillId || '',
        };
    }

    const skillId = action.skill_id || action.skillId || '';
    const skillName = (action.skill_name || action.skillName || '').toLowerCase();
    const skill = extractedSkills.find(s => s.id === skillId)
        || extractedSkills.find(s => skillName && s.name.toLowerCase() === skillName);

    return { skill: skill || null, skillId: skill?.id || skillId };
}

function getSkillAuthHeaders(skill, requests) {
    try {
        const skillUrl = new URL(skill.url_template.replace(/\{[^}]+\}/g, 'placeholder'));
        const skillPathPrefix = skillUrl.pathname.split('{')[0] || skillUrl.pathname;
        const matchReq = [...requests].reverse().find(r => {
            try {
                const requestUrl = new URL(r.url);
                return requestUrl.hostname === skillUrl.hostname
                    && requestUrl.pathname.startsWith(skillPathPrefix)
                    && String(r.method || '').toUpperCase() === String(skill.method || '').toUpperCase();
            } catch {
                return false;
            }
        });
        return matchReq?.requestHeaders ? extractAuthHeaders(matchReq.requestHeaders) : {};
    } catch (e) {
        console.warn('[WAT] Auth header extraction failed:', e.message);
        return {};
    }
}

function shouldExecuteSkillInTab(tabUrl, skillUrlTemplate) {
    try {
        if (!tabUrl || !skillUrlTemplate) return false;
        const tabOrigin = new URL(tabUrl).origin;
        const skillOrigin = new URL(skillUrlTemplate.replace(/\{[^}]+\}/g, 'placeholder')).origin;
        return tabOrigin === skillOrigin;
    } catch {
        return false;
    }
}

function summarizeWorkflowForPreview(workflow) {
    return {
        id: workflow.id,
        name: workflow.name,
        actionCount: workflow.actions?.length || 0,
        updatedAt: workflow.updatedAt || workflow.createdAt || Date.now(),
        actions: (workflow.actions || []).map(describeActionForDiff),
    };
}

function buildWorkflowDiff(existingWorkflow, proposedWorkflow) {
    const existingActions = existingWorkflow?.actions || [];
    const proposedActions = proposedWorkflow?.actions || [];
    const max = Math.max(existingActions.length, proposedActions.length);
    const changes = [];
    let added = 0;
    let removed = 0;
    let changed = 0;
    let unchanged = 0;

    for (let index = 0; index < max; index++) {
        const before = existingActions[index] ? describeActionForDiff(existingActions[index]) : null;
        const after = proposedActions[index] ? describeActionForDiff(proposedActions[index]) : null;
        let status = 'unchanged';
        if (!before && after) {
            status = 'added';
            added++;
        } else if (before && !after) {
            status = 'removed';
            removed++;
        } else if (before !== after) {
            status = 'changed';
            changed++;
        } else {
            unchanged++;
        }

        changes.push({ step: index + 1, status, before, after });
    }

    return {
        mode: existingWorkflow ? 'update' : 'new',
        added,
        removed,
        changed,
        unchanged,
        changes: changes.slice(0, 20),
    };
}

function describeActionForDiff(action) {
    switch (action?.type) {
        case 'navigate':
            return `navigate ${action.url || ''}`;
        case 'api_call':
            return `api_call ${action.skillName || action.skill_id || action.skill?.name || ''}`;
        case 'click':
        case 'input':
        case 'select':
        case 'toggle':
        case 'keypress':
            return `${action.type} ${action.text || action.ariaLabel || action.name || action.selectors?.text || action.selectors?.aria || action.selectors?.name || action.selectors?.id || action.selectors?.css || ''}`;
        case 'scroll':
            return `scroll ${action.scrollY || 0}`;
        default:
            return action?.type || 'action';
    }
}

function sanitizeRequestForAI(req, index) {
    return {
        id: req.id || `req-${index + 1}`,
        method: req.method || 'GET',
        url: req.url || '',
        status: req.status || 0,
        type: req.type || '',
        contentType: req.contentType || '',
        duration: req.duration || 0,
        requestHeaders: sanitizeHeadersForAI(req.requestHeaders),
        responseHeaders: sanitizeHeadersForAI(req.responseHeaders),
        requestBody: truncateText(req.requestBody, MAX_AI_BODY_CHARS),
        responseBody: truncateText(req.responseBody, MAX_AI_BODY_CHARS),
        error: req.error || null,
    };
}

function sanitizeHeadersForAI(headers = {}) {
    const sanitized = {};
    for (const [key, value] of Object.entries(headers || {})) {
        sanitized[key] = SENSITIVE_HEADER_KEYS.has(String(key).toLowerCase())
            ? '[REDACTED]'
            : truncateText(String(value), MAX_AI_HEADER_CHARS);
    }
    return sanitized;
}

function buildNetworkDigest(requests) {
    const digest = new Map();

    for (const req of requests) {
        const summary = buildRequestSummaryKey(req);
        const existing = digest.get(summary.key);

        if (existing) {
            existing.count += 1;
            existing.avgDurationTotal += req.duration || 0;
            existing.statuses.add(req.status || 0);
            continue;
        }

        digest.set(summary.key, {
            key: summary.key,
            method: req.method || 'GET',
            path: summary.path,
            host: summary.host,
            count: 1,
            avgDurationTotal: req.duration || 0,
            statuses: new Set([req.status || 0]),
            contentType: req.contentType || '',
            requestBody: truncateText(req.requestBody, 200),
            error: req.error || null,
        });
    }

    return Array.from(digest.values())
        .map(item => ({
            key: item.key,
            method: item.method,
            host: item.host,
            path: item.path,
            count: item.count,
            avgDuration: Math.round(item.avgDurationTotal / item.count),
            statuses: Array.from(item.statuses).sort(),
            contentType: item.contentType,
            requestBody: item.requestBody,
            error: item.error,
        }))
        .sort((a, b) => b.count - a.count)
        .slice(0, MAX_AI_DIGEST_ITEMS);
}

function buildRequestSummaryKey(req) {
    try {
        const parsed = new URL(req.url || '');
        return {
            key: `${req.method || 'GET'} ${parsed.host}${parsed.pathname}`,
            host: parsed.host,
            path: parsed.pathname,
        };
    } catch {
        return {
            key: `${req.method || 'GET'} ${req.url || ''}`,
            host: '',
            path: req.url || '',
        };
    }
}

function truncateText(value, maxChars) {
    if (value === null || value === undefined || value === '') return null;
    const text = String(value);
    return text.length > maxChars ? `${text.slice(0, maxChars)}...` : text;
}

// ============================================================================
// NETWORK INSPECTOR → SIDE PANEL LIVE FEED
// ============================================================================

networkInspector.on((event, data) => {
    if (event === 'request') {
        // Broadcast to all extension views (side panel, popup)
        chrome.runtime.sendMessage({
            type: 'NETWORK_REQUEST',
            request: { ...data }
        }).catch(() => { /* no listeners */ });
    }
});
