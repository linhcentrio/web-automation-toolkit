/**
 * Web Automation Toolkit — Trajectory Logger
 * =============================================
 * Record step-by-step execution traces for debugging and analysis.
 * Adapted from vibeclaw_extension/agent/trajectory-logger.js.
 */

export class TrajectoryLogger {
    constructor() {
        this._sessions = [];
        this._currentSession = null;
        this._maxSessions = 50;
    }

    /**
     * Start a new recording session
     */
    startSession(metadata = {}) {
        this._currentSession = {
            id: `tl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            startTime: Date.now(),
            metadata,
            steps: [],
            errors: 0,
            successes: 0,
        };

        if (this._sessions.length >= this._maxSessions) {
            this._sessions.shift();
        }
        this._sessions.push(this._currentSession);

        console.log(`[TrajectoryLogger] ▶️ Session started: ${this._currentSession.id}`);
        return this._currentSession.id;
    }

    /**
     * Record a step in the current session
     */
    recordStep(data) {
        if (!this._currentSession) this.startSession();

        const step = {
            idx: this._currentSession.steps.length,
            timestamp: Date.now(),
            elapsed: Date.now() - this._currentSession.startTime,
            tool: data.tool || 'unknown',
            args: data.args || {},
            result: typeof data.result === 'string'
                ? data.result.substring(0, 500)
                : JSON.stringify(data.result || '').substring(0, 500),
            success: data.success !== false,
            error: data.error || null,
            duration: data.duration || 0,
        };

        if (step.success) this._currentSession.successes++;
        else this._currentSession.errors++;

        this._currentSession.steps.push(step);
        return step;
    }

    /**
     * End the current session
     */
    endSession(summary = '') {
        if (!this._currentSession) return null;

        this._currentSession.endTime = Date.now();
        this._currentSession.totalDuration = Date.now() - this._currentSession.startTime;
        this._currentSession.summary = summary;
        this._currentSession.totalSteps = this._currentSession.steps.length;

        const session = this._currentSession;
        this._currentSession = null;

        console.log(`[TrajectoryLogger] ⏹️ Session ended: ${session.id} (${session.totalSteps} steps, ${session.errors} errors)`);
        return session;
    }

    /**
     * Get session summaries
     */
    getSessions() {
        return this._sessions.map(s => ({
            id: s.id,
            startTime: s.startTime,
            endTime: s.endTime,
            totalSteps: s.steps?.length || 0,
            successes: s.successes,
            errors: s.errors,
            metadata: s.metadata,
            summary: s.summary
        }));
    }

    /**
     * Get full session by ID
     */
    getSession(sessionId) {
        return this._sessions.find(s => s.id === sessionId) || null;
    }

    get currentSession() { return this._currentSession; }
}

export const trajectoryLogger = new TrajectoryLogger();
