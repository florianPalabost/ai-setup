import { matchesAny } from './paths.mjs'

export const WAIT_REASONS = Object.freeze({
    dependsOn: 'depends on',
    overlaps: 'touches the same files as',
})

export const DEFAULT_BATCH_SIZE = 4

/**
 * Picks the tickets that can run now, in number order. Every branch starts from the base, so a ticket that
 * touches the files of a chosen ticket or of an open PR waits for that one to merge.
 * @param {{ number: number, files: string[], dependsOn: number[] }[]} tickets
 * @param {{ number: number, files: string[] }[]} openPrs
 * @returns {{ batch: number[], waiting: { number: number, reason: string }[] }}
 */
export function chooseBatch({ tickets, openPrs = [], openIssues = [], ignore = [], max = DEFAULT_BATCH_SIZE }) {
    const relevant = (files) => files.filter((file) => !matchesAny(file, ignore))
    const taken = openPrs.map((pr) => ({ label: `PR #${pr.number}`, files: new Set(relevant(pr.files)) }))
    const batch = []
    const waiting = []

    for (const ticket of [...tickets].sort((left, right) => left.number - right.number)) {
        const blocker = ticket.dependsOn.find((number) => number !== ticket.number && openIssues.includes(number))
        const files = relevant(ticket.files)
        const overlap = taken.find((other) => files.some((file) => other.files.has(file)))
        if (blocker !== undefined) {
            waiting.push({ number: ticket.number, reason: `${WAIT_REASONS.dependsOn} #${blocker}` })
        } else if (overlap) {
            waiting.push({ number: ticket.number, reason: `${WAIT_REASONS.overlaps} ${overlap.label}` })
        } else if (batch.length === max) {
            waiting.push({ number: ticket.number, reason: `the batch is full (${max})` })
        } else {
            batch.push(ticket.number)
            taken.push({ label: `#${ticket.number}`, files: new Set(files) })
        }
    }

    return { batch, waiting }
}

/** A ticket the model left out, or gave no files for, can't be compared with the others. */
export function parsePlan(structuredOutput, issueNumbers) {
    const planned = new Map((structuredOutput?.tickets ?? []).map((ticket) => [ticket.number, ticket]))

    return {
        tickets: issueNumbers.filter((number) => planned.get(number)?.files?.length > 0).map((number) => planned.get(number)),
        unplanned: issueNumbers.filter((number) => !(planned.get(number)?.files?.length > 0)),
    }
}

export function planReport({ batch, waiting, titles }) {
    const name = (number) => `#${number} ${titles.get(number) ?? ''}`.trim()

    return [
        batch.length > 0 ? 'Can run now, in this order:' : 'Nothing can run now.',
        ...batch.map((number) => `- ${name(number)}`),
        ...(waiting.length > 0 ? ['', 'Waiting:', ...waiting.map(({ number, reason }) => `- ${name(number)}: ${reason}`)] : []),
    ].join('\n')
}
