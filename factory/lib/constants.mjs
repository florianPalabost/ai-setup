export const LABELS = Object.freeze({
    ready: 'ready-for-agent',
    working: 'agent-working',
    done: 'agent-done',
    human: 'ready-for-human',
})

export const FACTORY_LABELS = Object.freeze([
    { name: LABELS.working, color: 'FBCA04', description: 'A factory run is working on this ticket' },
    { name: LABELS.done, color: '0E8A16', description: 'Factory run finished; its PR is ready for your review' },
])

export const ERROR_CODES = Object.freeze({
    usage: 'usage',
    notARepo: 'not_a_repo',
    missingTool: 'missing_tool',
    commandFailed: 'command_failed',
    issueNotOpen: 'issue_not_open',
    issueLocked: 'issue_locked',
    noReadyIssue: 'no_ready_issue',
    agentFailed: 'agent_failed',
    invalidReview: 'invalid_review',
    invalidPrBody: 'invalid_pr_body',
    unsafeConfig: 'unsafe_config',
    noRun: 'no_run',
    runInProgress: 'run_in_progress',
    noSession: 'no_session',
    noWorktree: 'no_worktree',
    stackNotConfigured: 'stack_not_configured',
    remoteUnreachable: 'remote_unreachable',
    baseRed: 'base_red',
    noCommits: 'no_commits',
    containerFailed: 'container_failed',
    notReady: 'not_ready',
    invalidPlan: 'invalid_plan',
    invalidProof: 'invalid_proof',
    appNotStarted: 'app_not_started',
})

/** Errors no ticket can cause: the base is red, or Docker is down. The ticket stays approved, and every other ticket would fail the same way. */
export const NOT_THE_TICKETS_FAULT = Object.freeze([ERROR_CODES.baseRed, ERROR_CODES.containerFailed])

export const SYSTEM_ERROR_CODES = Object.freeze({
    brokenPipe: 'EPIPE',
    notPermitted: 'EPERM',
})

export const RESUME_STEPS = Object.freeze({
    checks: 'checks',
    review: 'review',
    pr: 'pr',
})

export const REVIEW_VERDICTS = Object.freeze({
    pass: 'pass',
    fail: 'fail',
})

/** `broken`: the change was seen not to work. `unproven`: it couldn't be tried, so a human has to. */
export const PROOF_VERDICTS = Object.freeze({
    proven: 'proven',
    broken: 'broken',
    unproven: 'unproven',
})

export const REVIEW_AXES = Object.freeze(['standards', 'spec'])

export const AXIS_STATUSES = Object.freeze({
    complete: 'complete',
    incomplete: 'incomplete',
})

export const STOPPED_RUN_PREFIX = 'Factory run stopped:'

export class FactoryError extends Error {
    constructor(code, message) {
        super(message)
        this.code = code
    }
}

export const branchForIssue = (issueNumber) => `agent/issue-${issueNumber}`
