import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { agentLogName, runClaude, sandboxSettings, writeSandboxSettings } from './agent.mjs'
import { ERROR_CODES, FactoryError, LABELS } from './constants.mjs'
import { listReadyIssues, openIssueNumbers, openPrFiles, viewIssue } from './github.mjs'
import { chooseBatch, parsePlan, planReport } from './plan.mjs'
import { PLAN_ALLOWED_TOOLS, PLAN_SCHEMA, planPrompt } from './prompts.mjs'
import { addDetachedWorktree, fetchBase, planWorktreePathFor, removeWorktree } from './worktree.mjs'

/** The model only reads the base's code to say which files each ticket touches; the choice is made here. */
async function filesPerTicket({ repo, config, issues, sandbox, log }) {
    const runDir = join(repo.gitDir, 'factory', 'plans', new Date().toISOString().replace(/[:.]/g, '-'))
    const path = planWorktreePathFor(repo.root)
    const logPath = join(runDir, agentLogName('plan'))
    await mkdir(runDir, { recursive: true })
    await addDetachedWorktree({ root: repo.root, path, ref: await fetchBase({ root: repo.root, base: config.baseBranch }) })
    const settingsPath = sandbox ? join(runDir, 'srt-settings.json') : null
    if (settingsPath) {
        await writeSandboxSettings(settingsPath, sandboxSettings({ worktreePath: path, gitDir: repo.gitDir, extraDenyRead: config.sandbox.denyRead }))
    }
    log(`reading the code for ${issues.length} ticket(s) with ${config.models.plan}…`)
    try {
        const { structuredOutput } = await runClaude({ cwd: path, settingsPath, prompt: planPrompt({ issues }), model: config.models.plan, permissionMode: 'dontAsk', allowedTools: PLAN_ALLOWED_TOOLS, jsonSchema: PLAN_SCHEMA, timeoutMinutes: config.agentTimeoutMinutes, logPath })
        if (!Array.isArray(structuredOutput?.tickets)) {
            throw new FactoryError(ERROR_CODES.invalidPlan, `the plan run returned no tickets (log: ${logPath})`)
        }

        return structuredOutput
    } finally {
        await removeWorktree({ root: repo.root, path })
    }
}

/** @returns {Promise<{ batch: number[], waiting: { number: number, reason: string }[], report: string }>} */
export async function planBatch({ repo, config, max, sandbox, log }) {
    const cwd = repo.root
    const approved = (await listReadyIssues({ cwd })).filter((issue) => !issue.labels.includes(LABELS.working))
    const blocked = approved.filter((issue) => issue.openBlockers > 0).map(({ number }) => ({ number, reason: 'has an open blocker on GitHub' }))
    const candidates = approved.filter((issue) => issue.openBlockers === 0)
    const titles = new Map(approved.map(({ number, title }) => [number, title]))
    if (candidates.length === 0) {
        return { batch: [], waiting: blocked, report: planReport({ batch: [], waiting: blocked, titles }) }
    }

    const [issues, openPrs, openIssues] = await Promise.all([
        Promise.all(candidates.map(({ number }) => viewIssue(number, { cwd }))),
        openPrFiles({ cwd }),
        openIssueNumbers({ cwd }),
    ])
    const { tickets, unplanned } = parsePlan(await filesPerTicket({ repo, config, issues, sandbox, log }), candidates.map(({ number }) => number))
    const chosen = chooseBatch({ tickets, openPrs, openIssues, ignore: config.plan.ignore, max })
    const waiting = [...chosen.waiting, ...unplanned.map((number) => ({ number, reason: "the planner couldn't tell which files it touches" })), ...blocked]

    return { batch: chosen.batch, waiting, report: planReport({ batch: chosen.batch, waiting, titles }) }
}
