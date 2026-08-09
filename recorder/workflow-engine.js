/**
 * Web Automation Toolkit — Workflow Engine
 * ===========================================
 * Save, load, replay, and manage workflow definitions.
 * Adapted from vibeclaw_extension/tools/workflow-engine.js.
 */

import { buildRequest, executeSkill, executeSkillInTab, getSkillCookies } from '../core/api-executor.js';
import { extractAuthHeaders } from '../core/api-executor.js';
import { networkInspector } from '../core/network-inspector.js';
import { validateWorkflowDefinition } from '../core/workflow-validator.js';

const STORAGE_KEY = 'wat_workflows';

export class WorkflowEngine {
    constructor() {
        this._workflows = []; // Array of workflow definitions
        this._isReplaying = false;
        this._replayAbort = null;
    }

    async init() {
        try {
            const data = await chrome.storage.local.get(STORAGE_KEY);
            this._workflows = data[STORAGE_KEY] || [];
            let mutated = false;
            for (const workflow of this._workflows) {
                if (!workflow.metadata) workflow.metadata = {};
                if (!Array.isArray(workflow.runHistory)) {
                    workflow.runHistory = workflow.lastRunSummary ? [workflow.lastRunSummary] : [];
                    mutated = true;
                }
                if (!workflow.metadata.validation) {
                    workflow.metadata.validation = validateWorkflowDefinition(workflow);
                    mutated = true;
                }
            }
            if (mutated) {
                await this._save();
            }
            console.log(`[WorkflowEngine] 📂 Loaded ${this._workflows.length} workflows`);
        } catch (e) {
            console.warn('[WorkflowEngine] Init error:', e.message);
        }
    }

    /**
     * Create workflow from recorded actions
     * @param {string} name - Workflow name
     * @param {Array} actions - From content.js recording
     * @param {Object} metadata - Additional metadata
     */
    async createWorkflow(name, actions, metadata = {}) {
        const validation = metadata.validation || validateWorkflowDefinition({ name, actions });
        const workflow = {
            id: `wf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name,
            actions: actions.map(a => ({ ...a })),
            createdAt: Date.now(),
            updatedAt: Date.now(),
            metadata: {
                ...metadata,
                validation,
                startUrl: actions[0]?.url || '',
                actionCount: actions.length,
                duration: actions.length > 0 ?
                    (actions[actions.length - 1].elapsed || 0) : 0
            },
            runCount: 0,
            lastRunAt: null,
            lastRunSummary: null,
            runHistory: [],
            schedule: null, // For scheduled execution
            variables: {} // User-defined variables
        };

        this._workflows.push(workflow);
        await this._save();
        console.log(`[WorkflowEngine] ✅ Created: "${name}" (${actions.length} actions)`);
        return workflow;
    }

    /**
     * List all workflows
     */
    listWorkflows() {
        return this._workflows.map(w => ({
            id: w.id,
            name: w.name,
            actionCount: w.metadata?.actionCount || w.actions?.length || 0,
            createdAt: w.createdAt,
            runCount: w.runCount,
            lastRunAt: w.lastRunAt,
            startUrl: w.metadata?.startUrl || '',
            validation: summarizeValidation(w.metadata?.validation),
            lastRunSummary: summarizeRunSummary(w.lastRunSummary),
            runHistoryPreview: summarizeRunHistory(w.runHistory),
        }));
    }

    findWorkflowByName(name) {
        const normalized = String(name || '').trim().toLowerCase();
        if (!normalized) return null;
        return [...this._workflows]
            .reverse()
            .find(workflow => String(workflow.name || '').trim().toLowerCase() === normalized) || null;
    }

    /**
     * Get workflow by ID
     */
    getWorkflow(id) {
        return this._workflows.find(w => w.id === id) || null;
    }

    /**
     * Delete workflow by ID
     */
    async deleteWorkflow(id) {
        this._workflows = this._workflows.filter(w => w.id !== id);
        await this._save();
        return true;
    }

    async updateWorkflow(id, updates = {}) {
        const workflow = this.getWorkflow(id);
        if (!workflow) throw new Error(`Workflow ${id} not found`);

        const name = updates.name || workflow.name;
        const actions = Array.isArray(updates.actions) ? updates.actions.map(action => ({ ...action })) : workflow.actions;
        const validation = updates.metadata?.validation || validateWorkflowDefinition({ name, actions });

        workflow.name = name;
        workflow.actions = actions;
        workflow.updatedAt = Date.now();
        workflow.metadata = {
            ...workflow.metadata,
            ...(updates.metadata || {}),
            validation,
            startUrl: actions[0]?.url || workflow.metadata?.startUrl || '',
            actionCount: actions.length,
            duration: actions.length > 0 ? (actions[actions.length - 1].elapsed || 0) : 0,
        };
        workflow.runCount = 0;
        workflow.lastRunAt = null;
        workflow.lastRunSummary = null;
        workflow.runHistory = [];

        await this._save();
        return workflow;
    }

    /**
     * Replay a workflow on the active tab
     * @param {string} id - Workflow ID
     * @param {number} tabId - Target tab
     * @param {Object} options - { speed, onStep, onComplete }
     */
    async replayWorkflow(id, tabId, options = {}) {
        const workflow = this.getWorkflow(id);
        if (!workflow) throw new Error(`Workflow ${id} not found`);
        if (this._isReplaying) throw new Error('Already replaying a workflow');

        const validation = await this.validateWorkflow(id, tabId);
        if (!validation.valid && validation.blockingIssues > 0) {
            throw new Error(`Workflow has ${validation.blockingIssues} blocking validation issue(s)`);
        }

        this._isReplaying = true;
        this._replayAbort = new AbortController();
        const { speed = 1.0, onStep, onComplete } = options;

        console.log(`[WorkflowEngine] ▶️ Replaying "${workflow.name}" (${workflow.actions.length} actions)`);

        let stepIdx = 0;
        let errors = 0;
        const replayContext = {};
        const stepResults = [];
        const runStartedAt = Date.now();

        try {
            // Navigate to start URL
            if (workflow.metadata?.startUrl && workflow.actions[0]?.type !== 'navigate') {
                await chrome.tabs.update(tabId, { url: workflow.metadata.startUrl });
                await new Promise(r => setTimeout(r, 2000 / speed));
            }

            for (const action of workflow.actions) {
                if (this._replayAbort.signal.aborted) break;

                stepIdx++;
                onStep?.({
                    step: stepIdx,
                    total: workflow.actions.length,
                    action
                });

                const stepStartedAt = Date.now();
                try {
                    const stepResult = await this._executeAction(tabId, action, speed, replayContext);
                    stepResults.push({
                        step: stepIdx,
                        type: action.type,
                        success: true,
                        duration: Date.now() - stepStartedAt,
                        summary: describeAction(action),
                        status: stepResult?.status || null,
                    });
                } catch (e) {
                    errors++;
                    stepResults.push({
                        step: stepIdx,
                        type: action.type,
                        success: false,
                        duration: Date.now() - stepStartedAt,
                        summary: describeAction(action),
                        error: e.message,
                    });
                    console.warn(`[WorkflowEngine] Step ${stepIdx} failed:`, e.message);
                    // Continue despite errors (self-healing)
                }

                // Wait between actions (based on original timing)
                if (stepIdx < workflow.actions.length) {
                    const nextAction = workflow.actions[stepIdx];
                    const delay = nextAction?.elapsed
                        ? Math.min((nextAction.elapsed - action.elapsed) / speed, 5000)
                        : 500 / speed;
                    await new Promise(r => setTimeout(r, Math.max(delay, 200)));
                }
            }

            // Update workflow stats
            workflow.runCount++;
            workflow.lastRunAt = Date.now();
            workflow.lastRunSummary = {
                success: errors === 0,
                errors,
                steps: stepIdx,
                duration: Date.now() - runStartedAt,
                completedAt: Date.now(),
                results: stepResults.slice(-30),
            };
            workflow.runHistory = [workflow.lastRunSummary, ...(workflow.runHistory || [])].slice(0, 10);
            await this._save();

            const result = { success: errors === 0, steps: stepIdx, errors, stepResults, validation };
            onComplete?.(result);
            return result;

        } finally {
            this._isReplaying = false;
            this._replayAbort = null;
        }
    }

    /**
     * Stop active replay
     */
    stopReplay() {
        if (this._replayAbort) {
            this._replayAbort.abort();
            this._isReplaying = false;
        }
    }

    get isReplaying() { return this._isReplaying; }

    async validateWorkflow(id, tabId = null) {
        const workflow = this.getWorkflow(id);
        if (!workflow) throw new Error(`Workflow ${id} not found`);

        let liveSelectorChecks = tabId ? await this._probeSelectors(tabId, workflow.actions) : {};
        const repairSummary = tabId ? await this._repairSelectors(tabId, workflow.actions, liveSelectorChecks) : { repairedCount: 0, details: [] };
        if (repairSummary.repairedCount > 0) {
            liveSelectorChecks = await this._probeSelectors(tabId, workflow.actions);
        }

        const validation = validateWorkflowDefinition(workflow, { liveSelectorChecks });
        validation.autoRepair = repairSummary;
        workflow.metadata = {
            ...workflow.metadata,
            validation,
        };
        workflow.updatedAt = Date.now();
        await this._save();
        return validation;
    }

    /**
     * Execute a single action on a tab via content script
     */
    async _executeAction(tabId, action, speed = 1.0, replayContext = {}) {
        if (action.type === 'navigate') {
            if (!action.url) {
                throw new Error('Navigate action missing URL');
            }
            const resolvedUrl = resolveTemplateValue(action.url, replayContext);
            await chrome.tabs.update(tabId, { url: resolvedUrl });
            await new Promise(r => setTimeout(r, Math.max(1000 / speed, 300)));
            return { success: true };
        }

        if (action.type === 'api_call') {
            if (!action.skill) {
                throw new Error(`API action missing skill: ${action.skill_id || 'unknown'}`);
            }

            const mergedParams = resolveTemplateValue({ ...action.params }, replayContext);
            const authHeaders = {
                ...(action.authHeaders || {}),
                ...getLatestAuthHeaders(action.skill),
            };
            const request = buildRequest(action.skill, mergedParams || {}, {
                authHeaders,
            });
            const canUsePageContext = await shouldUsePageContext(tabId, request.url);
            const result = canUsePageContext
                ? await executeSkillInTab(tabId, action.skill, mergedParams || {}, {
                    authHeaders,
                    timeout: action.timeout || 30000,
                    raw: !!action.raw,
                })
                : await executeSkill(action.skill, mergedParams || {}, {
                    cookies: action.skill.auth_required ? await getSkillCookies(action.skill) : [],
                    authHeaders,
                    timeout: action.timeout || 30000,
                    raw: !!action.raw,
                });

            if (!result.success) {
                throw new Error(result.error || `API call failed (${result.status || 'unknown'})`);
            }

            collectReplayContext(result.data, replayContext);

            return result;
        }

        return new Promise((resolve, reject) => {
            chrome.tabs.sendMessage(tabId, {
                type: 'EXECUTE_ACTION',
                action
            }, (response) => {
                if (chrome.runtime.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                } else if (response?.error) {
                    reject(new Error(response.error));
                } else {
                    resolve(response);
                }
            });
        });
    }

    async _save() {
        try {
            await chrome.storage.local.set({ [STORAGE_KEY]: this._workflows });
        } catch (e) {
            console.warn('[WorkflowEngine] Save error:', e.message);
        }
    }

    async _probeSelectors(tabId, actions) {
        const items = actions.map((action, index) => ({
            index,
            selectors: action.selectors || null,
        }));

        try {
            const response = await new Promise((resolve) => {
                chrome.tabs.sendMessage(tabId, {
                    type: 'VALIDATE_SELECTORS_BATCH',
                    items,
                }, (result) => {
                    if (chrome.runtime.lastError) {
                        resolve({ results: [] });
                    } else {
                        resolve(result || { results: [] });
                    }
                });
            });

            const mapped = {};
            for (const [index, result] of (response.results || []).entries()) {
                mapped[index] = result;
            }
            return mapped;
        } catch {
            return {};
        }
    }

    async _repairSelectors(tabId, actions, liveSelectorChecks) {
        const items = actions
            .map((action, index) => ({ action, index, liveMatch: liveSelectorChecks[index] }))
            .filter(({ action, liveMatch }) => action?.selectors && !liveMatch?.found);

        if (items.length === 0) {
            return { repairedCount: 0, details: [] };
        }

        try {
            const response = await new Promise((resolve) => {
                chrome.tabs.sendMessage(tabId, {
                    type: 'REPAIR_SELECTORS_BATCH',
                    items,
                }, (result) => {
                    if (chrome.runtime.lastError) {
                        resolve({ results: [] });
                    } else {
                        resolve(result || { results: [] });
                    }
                });
            });

            let repairedCount = 0;
            const details = [];
            for (let i = 0; i < items.length; i++) {
                const suggestion = response.results?.[i];
                if (!suggestion) continue;

                const action = items[i].action;
                if (suggestion.repaired && suggestion.selectors) {
                    action.selectors = suggestion.selectors;
                    repairedCount++;
                    details.push({
                        step: items[i].index + 1,
                        matchedBy: suggestion.matchedBy,
                        text: suggestion.text || '',
                        score: suggestion.score || 0,
                    });
                } else if (suggestion.reason) {
                    details.push({
                        step: items[i].index + 1,
                        reason: suggestion.reason,
                    });
                }
            }

            return { repairedCount, details };
        } catch {
            return { repairedCount: 0, details: [] };
        }
    }

    /**
     * Export workflow as JSON
     */
    exportAsJSON(id) {
        const wf = this.getWorkflow(id);
        if (!wf) return null;
        return JSON.stringify(wf, null, 2);
    }

    /**
     * Import workflow from JSON
     */
    async importFromJSON(jsonStr) {
        try {
            const wf = JSON.parse(jsonStr);
            if (!wf.id || !wf.actions) throw new Error('Invalid workflow format');
            wf.id = `wf-${Date.now()}-import`;
            wf.createdAt = Date.now();
            wf.runHistory = Array.isArray(wf.runHistory) ? wf.runHistory : [];
            wf.metadata = {
                ...(wf.metadata || {}),
                validation: validateWorkflowDefinition(wf),
            };
            this._workflows.push(wf);
            await this._save();
            return wf;
        } catch (e) {
            throw new Error(`Import failed: ${e.message}`);
        }
    }
}

function getLatestAuthHeaders(skill) {
    try {
        const skillUrl = new URL(skill.url_template.replace(/\{[^}]+\}/g, 'placeholder'));
        const prefix = skillUrl.pathname.split('{')[0] || skillUrl.pathname;
        const match = [...networkInspector.getRequests()].reverse().find((req) => {
            try {
                const requestUrl = new URL(req.url);
                return requestUrl.hostname === skillUrl.hostname
                    && requestUrl.pathname.startsWith(prefix)
                    && String(req.method || '').toUpperCase() === String(skill.method || '').toUpperCase();
            } catch {
                return false;
            }
        });

        return match?.requestHeaders ? extractAuthHeaders(match.requestHeaders) : {};
    } catch {
        return {};
    }
}

async function shouldUsePageContext(tabId, requestUrl) {
    try {
        const tab = await chrome.tabs.get(tabId);
        if (!tab?.url || !requestUrl) return false;
        return new URL(tab.url).origin === new URL(requestUrl).origin;
    } catch {
        return false;
    }
}

function collectReplayContext(data, replayContext) {
    if (!data || typeof data !== 'object') return;

    const queue = Array.isArray(data) ? data.slice(0, 3) : [data];
    for (const item of queue) {
        if (!item || typeof item !== 'object') continue;
        for (const [key, value] of Object.entries(item)) {
            if (value === null || value === undefined) continue;
            if (/id$/i.test(key) || /token$/i.test(key) || /slug$/i.test(key) || /^url$/i.test(key)) {
                replayContext[key] = value;
            }
        }
    }
}

function resolveTemplateValue(value, replayContext) {
    if (typeof value === 'string') {
        return value.replace(/\{([^}]+)\}/g, (match, key) => {
            return replayContext[key] !== undefined ? String(replayContext[key]) : match;
        });
    }

    if (Array.isArray(value)) {
        return value.map(item => resolveTemplateValue(item, replayContext));
    }

    if (value && typeof value === 'object') {
        const resolved = {};
        for (const [key, child] of Object.entries(value)) {
            resolved[key] = resolveTemplateValue(child, replayContext);
        }
        return resolved;
    }

    return value;
}

function summarizeValidation(validation) {
    if (!validation) return null;
    return {
        status: validation.status,
        reliabilityScore: validation.reliabilityScore,
        blockingIssues: validation.blockingIssues,
        warningCount: validation.warningCount,
        autoRepair: validation.autoRepair || { repairedCount: 0, details: [] },
    };
}

function summarizeRunSummary(summary) {
    if (!summary) return null;
    const failed = (summary.results || []).filter(result => !result.success).slice(0, 3);
    return {
        success: summary.success,
        errors: summary.errors,
        steps: summary.steps,
        duration: summary.duration,
        completedAt: summary.completedAt,
        failures: failed,
    };
}

function summarizeRunHistory(history = []) {
    return (history || []).slice(0, 5).map((entry) => ({
        success: entry.success,
        errors: entry.errors,
        steps: entry.steps,
        duration: entry.duration,
        completedAt: entry.completedAt,
        failures: (entry.results || []).filter(result => !result.success).slice(0, 2),
    }));
}

function describeAction(action) {
    switch (action?.type) {
        case 'navigate':
            return `navigate ${action.url || ''}`;
        case 'api_call':
            return `api_call ${action.skillName || action.skill_id || ''}`;
        case 'click':
        case 'input':
        case 'select':
        case 'toggle':
        case 'keypress':
            return `${action.type} ${action.selectors?.text || action.selectors?.aria || action.selectors?.id || action.selectors?.name || action.selectors?.css || ''}`;
        case 'scroll':
            return `scroll ${action.scrollY || 0}`;
        default:
            return action?.type || 'action';
    }
}

export const workflowEngine = new WorkflowEngine();
