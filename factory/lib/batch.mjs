import { LABELS, NOT_THE_TICKETS_FAULT } from './constants.mjs'

export const MAX_FAILURES_IN_A_ROW = 2

export const STOP_REASONS = Object.freeze({
    failures: 'failures',
    late: 'late',
    environment: 'environment',
})

const STOP_MESSAGES = Object.freeze({
    [STOP_REASONS.failures]: `${MAX_FAILURES_IN_A_ROW} tickets in a row failed`,
    [STOP_REASONS.late]: 'it is past the time to start new tickets',
})

/** The label is the maintainer's approval, so a batch never runs a ticket without it. */
export function refusedTickets(issueNumbers, readyIssues) {
    const ready = new Map(readyIssues.map((issue) => [issue.number, issue]))

    return issueNumbers.flatMap((number) => {
        if (!ready.has(number)) {
            return [`#${number} isn't labelled ${LABELS.ready}`]
        }

        return ready.get(number).openBlockers > 0 ? [`#${number} has an open blocker`] : []
    })
}

/** The next time the clock shows `HH:MM`, so `--until 05:00` given at 23:00 means tomorrow morning. */
export function nextTimeAt(clock, now = new Date()) {
    const [hours, minutes] = clock.split(':').map(Number)
    const deadline = new Date(now)
    deadline.setHours(hours, minutes, 0, 0)
    if (deadline <= now) {
        deadline.setDate(deadline.getDate() + 1)
    }

    return deadline
}

/**
 * Runs tickets one after the other. A ticket handed to a human counts as a failure, like one that stopped on an error.
 * @returns {Promise<{ results: { number: number, outcome: string, prUrl: string|null, error: string|null }[], notStarted: number[], stopReason: string|null, problem: string|null }>}
 */
export async function runBatch({ issueNumbers, runOne, startBefore = null, now = () => new Date(), log }) {
    const results = []
    let failuresInARow = 0
    let stopReason = null
    let problem = null

    for (const number of issueNumbers) {
        if (failuresInARow === MAX_FAILURES_IN_A_ROW) {
            stopReason = STOP_REASONS.failures
        } else if (startBefore && now() >= startBefore) {
            stopReason = STOP_REASONS.late
        }
        if (stopReason) {
            break
        }

        try {
            const { outcome, prUrl } = await runOne(number)
            results.push({ number, outcome, prUrl, error: null })
        } catch (error) {
            log(`#${number} stopped: ${error.message}`)
            if (NOT_THE_TICKETS_FAULT.includes(error.code)) {
                stopReason = STOP_REASONS.environment
                problem = error.message
                break
            }
            results.push({ number, outcome: LABELS.human, prUrl: null, error: error.message })
        }
        failuresInARow = results.at(-1).outcome === LABELS.done ? 0 : failuresInARow + 1
    }

    return { results, notStarted: issueNumbers.slice(results.length), stopReason, problem }
}

export function batchReport({ results, notStarted, stopReason, problem }) {
    const lines = results.map(({ number, outcome, prUrl, error }) => `- #${number}: ${outcome}${prUrl ? ` ${prUrl}` : ''}${error ? ` (${error})` : ''}`)
    if (notStarted.length > 0) {
        lines.push(`- Not started: ${notStarted.map((number) => `#${number}`).join(', ')} (${problem ?? STOP_MESSAGES[stopReason]})`)
    }

    return lines.join('\n')
}
