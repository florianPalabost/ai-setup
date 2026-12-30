import { existsSync } from 'node:fs'
import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { baselineCachePath, baselineChecks, failingChecks } from './checks.mjs'
import { agentLogName, runClaude, transcriptResult, sandboxSettings, writeSandboxSettings } from './agent.mjs'
import { allChecks } from './config.mjs'
import { containerNameFor, removeContainer, startContainer } from './container.mjs'
import { ERROR_CODES, FactoryError, LABELS, AXIS_STATUSES, RESUME_STEPS, REVIEW_AXES, REVIEW_VERDICTS, branchForIssue } from './constants.mjs'
import { RUN_STEP, STEP_NAMES, STEP_STATUSES, issueRunsDir, latestRun, progressRecorder } from './progress.mjs'
import { commentOnIssue, createDraftPr, editPrBody, findOpenPrForBranch, swapLabels, viewIssue } from './github.mjs'
import { CODING_DISALLOWED_TOOLS, PR_BODY_ALLOWED_TOOLS, PR_BODY_SCHEMA, REVIEW_ALLOWED_TOOLS, REVIEW_SCHEMA, implementPrompt, prBodyPrompt, reviewPrompt, reworkPrompt } from './prompts.mjs'
import { writeWatchLog } from './session.mjs'
import { startRelay } from './relay.mjs'
import { runSetup } from './setup.mjs'
import { promptToReachOrigin, commitsAhead, prepareWorktree, pushBranch, worktreePathFor } from './worktree.mjs'

const READ_ONLY_PERMISSION_MODE = 'dontAsk'

const NOT_REVIEWED = 'not run'

export function parseReview(structuredOutput, logPath) {
    const verdict = structuredOutput?.verdict
    if (!Object.values(REVIEW_VERDICTS).includes(verdict) || !Array.isArray(structuredOutput.findings)) {
        throw new FactoryError(ERROR_CODES.invalidReview, `review returned no valid verdict (log: ${logPath})`)
    }
    const incomplete = REVIEW_AXES.filter((axis) => structuredOutput.axes?.[axis] !== AXIS_STATUSES.complete)
    if (incomplete.length > 0) {
        throw new FactoryError(ERROR_CODES.invalidReview, `the ${incomplete.join(' and ')} part of the review didn't finish, so its verdict can't be trusted (log: ${logPath})`)
    }

    return { verdict, findings: structuredOutput.findings, report: structuredOutput.report ?? '' }
}

function parsePrBody(structuredOutput, logPath) {
    if (typeof structuredOutput?.body !== 'string' || structuredOutput.body.trim() === '') {
        throw new FactoryError(ERROR_CODES.invalidPrBody, `PR body run returned no body (log: ${logPath})`)
    }

    return structuredOutput.body.trim()
}

async function requireGreenBase({ repo, config, runDir, log, progress }) {
    const baseline = await progress.track(STEP_NAMES.baseline, () => baselineChecks({ repo, config, runDir, log, progress, step: STEP_NAMES.baseline }), {
        statusOf: (result) => (result.failing.length > 0 ? STEP_STATUSES.fail : STEP_STATUSES.pass),
    })
    if (baseline.failing.length === 0) {
        return
    }

    const failing = baseline.failing.map((command) => `\`${command}\``).join(', ')
    const where = baseline.cached ? `result cached in ${baselineCachePath(repo.gitDir, baseline.sha)}; delete it to check again` : `logs: ${baseline.runDir}`
    throw new FactoryError(ERROR_CODES.baseRed, `origin/${config.baseBranch} (${baseline.sha.slice(0, 7)}) already fails ${failing} before any change: fix the base first (${where})`)
}

async function setUpWorktree({ repo, path, branch, config, log, progress }) {
    const { created } = await prepareWorktree({ root: repo.root, path, branch, base: config.baseBranch })
    if (!created) {
        log('reusing the existing worktree')
        return
    }
    await progress.track(STEP_NAMES.setup, () => runSetup({ config, cwd: path, gitDir: repo.gitDir, log, progress, step: STEP_NAMES.setup }))
}

/** The agents' `php` and `composer` become stand-ins that ask the relay, because the sandbox can't reach Docker. */
async function startTestContainer({ repo, issueNumber, worktreePath, config }) {
    if (!config.container) {
        return { containerName: null, agentEnv: {}, allowWrite: [], stop: async () => {} }
    }

    const containerName = containerNameFor(issueNumber)
    await startContainer({ name: containerName, worktreePath, gitDir: repo.gitDir, container: config.container })
    const relay = await startRelay({ containerName, worktreePath, commands: config.container.commands, timeoutMs: config.checkTimeoutMinutes * 60_000 })

    return {
        containerName,
        agentEnv: { ...config.container.env, ...relay.env, PATH: `${relay.bin}:${process.env.PATH}` },
        allowWrite: [relay.requests],
        async stop() {
            await relay.stop()
            await removeContainer(containerName)
        },
    }
}

async function requireNoLiveRun(repo, issueNumber) {
    const run = await latestRun({ root: repo.root, gitDir: repo.gitDir, issueNumber })
    if (run && !run.finishedAt) {
        throw new FactoryError(ERROR_CODES.runInProgress, `a run on #${issueNumber} is still going: watch it with factory watch ${issueNumber}, or pass --force to take over`)
    }
}

async function requireWorkToContinue({ repo, issueNumber, path, base, branch }) {
    if (!existsSync(path)) {
        throw new FactoryError(ERROR_CODES.noWorktree, `#${issueNumber} has no worktree at ${path} to continue in: run it without --from`)
    }
    if (await commitsAhead({ root: repo.root, base, branch }) === 0) {
        throw new FactoryError(ERROR_CODES.noCommits, `${branch} has no commits ahead of origin/${base} to continue from: run #${issueNumber} without --from`)
    }
}

async function lastImplementationReport(gitDir, issueNumber) {
    const runsDir = issueRunsDir(gitDir, issueNumber)
    const runNames = existsSync(runsDir) ? (await readdir(runsDir)).sort().reverse() : []
    for (const name of runNames) {
        const report = await transcriptResult(join(runsDir, name, agentLogName('implement')))
        if (report) {
            return report
        }
    }

    return 'No report: no earlier implement step of this ticket finished with one.'
}

function reviewHeader(review, reworks) {
    return `Automated review: ${review.verdict}${reworks > 0 ? ` after ${reworks} rework run(s)` : ''}`
}

function prBody({ issue, body, review, reworks, implementationReport }) {
    return [
        `Closes #${issue.number}`,
        body,
        `<details>\n<summary>${reviewHeader(review, reworks)}</summary>\n\n${review.report || review.findings.map((finding) => `- ${finding}`).join('\n')}\n</details>`,
        `<details>\n<summary>Implementer's report</summary>\n\n${implementationReport}\n</details>`,
    ].join('\n\n')
}

export async function runTicket({ repo, issueNumber, config, options, log }) {
    const cwd = repo.root
    const issue = await viewIssue(issueNumber, { cwd })
    if (issue.state !== 'OPEN') {
        throw new FactoryError(ERROR_CODES.issueNotOpen, `#${issue.number} is ${issue.state.toLowerCase()}`)
    }
    if (issue.labels.includes(LABELS.working) && !options.force) {
        if (!options.from) {
            throw new FactoryError(ERROR_CODES.issueLocked, `#${issue.number} is labelled ${LABELS.working}; another run may be on it (use --force to take over)`)
        }
        await requireNoLiveRun(repo, issue.number)
    }
    if (!options.sandbox && config.permissionMode === 'bypassPermissions') {
        throw new FactoryError(ERROR_CODES.unsafeConfig, 'permissionMode "bypassPermissions" is only allowed inside the srt sandbox')
    }

    const base = config.baseBranch
    const branch = branchForIssue(issue.number)
    const worktreePath = worktreePathFor(repo.root, issue.number)
    const runDir = join(repo.gitDir, 'factory', `issue-${issue.number}`, new Date().toISOString().replace(/[:.]/g, '-'))
    const settingsWith = (allowWrite) => sandboxSettings({ worktreePath, gitDir: repo.gitDir, extraAllowWrite: [...config.sandbox.allowWrite, ...allowWrite], extraDenyRead: config.sandbox.denyRead })

    log(`#${issue.number} ${issue.title}`)
    log(`branch ${branch} · worktree ${worktreePath}`)
    if (options.from) {
        await requireWorkToContinue({ repo, issueNumber: issue.number, path: worktreePath, base, branch })
    }
    if (options.dryRun && options.from) {
        log(`dry run: would label ${LABELS.working} and continue from ${options.from} in the existing worktree, then push, write the body with /pr (${config.models.pr}) and open or update the draft PR into ${base}`)

        return { dryRun: true }
    }
    if (options.dryRun) {
        log(`dry run: would label ${LABELS.working}, run the checks on ${base} once per base commit, set up the worktree (${config.setup.length} setup command(s)), /implement with ${config.models.implement}, run ${config.checks.length} check(s) and /matt-code-review with ${config.models.review} (≤${config.maxReworks} rework), push, write the body with /pr (${config.models.pr}) and open a draft PR into ${base}`)
        log(options.sandbox ? `srt settings:\n${JSON.stringify(settingsWith([]), null, 2)}` : 'no sandbox: claude runs directly on the host')

        return { dryRun: true }
    }

    log('checking that origin accepts this machine (ssh may ask for your key passphrase now, not at the push)')
    if (!promptToReachOrigin({ root: cwd })) {
        throw new FactoryError(ERROR_CODES.remoteUnreachable, "can't reach origin with git, so the branch couldn't be pushed: load your ssh key (ssh-add) or fix the remote's credentials, then run again")
    }

    await mkdir(runDir, { recursive: true })
    const progress = progressRecorder(runDir)
    const finishRun = (status, detail) => progress.record({ step: RUN_STEP, status, detail })
    await progress.record({ step: RUN_STEP, status: STEP_STATUSES.running, pid: process.pid })
    await swapLabels(issue, { add: [LABELS.working], remove: [LABELS.ready, LABELS.done, LABELS.human] }, { cwd })

    const watchLog = writeWatchLog({ repo, issueNumber: issue.number, runDir })
    let testContainer = null
    try {
        if (options.from) {
            log(`continuing from ${options.from} in the existing worktree`)
        } else {
            if (allChecks(config).length > 0) {
                await requireGreenBase({ repo, config, runDir, log, progress })
            }
            await setUpWorktree({ repo, path: worktreePath, branch, config, log, progress })
        }

        testContainer = await startTestContainer({ repo, issueNumber: issue.number, worktreePath, config })
        let settingsPath = null
        if (options.sandbox) {
            settingsPath = join(runDir, 'srt-settings.json')
            await writeSandboxSettings(settingsPath, settingsWith(testContainer.allowWrite))
        }
        log(`run logs in ${runDir}`)
        const agentRun = (name, fields) => runClaude({ cwd: worktreePath, env: testContainer.agentEnv, settingsPath, timeoutMinutes: config.agentTimeoutMinutes, logPath: join(runDir, agentLogName(name)), ...fields })

        let implementationReport
        if (options.from) {
            implementationReport = await lastImplementationReport(repo.gitDir, issue.number)
        } else {
            log(`implementing with ${config.models.implement}…`)
            const implementation = await progress.track(
                STEP_NAMES.implement,
                () => agentRun('implement', { prompt: implementPrompt({ issue, base, checks: config.checks, slowChecks: config.slowChecks, inContainer: Boolean(config.container) }), model: config.models.implement, permissionMode: config.permissionMode, disallowedTools: CODING_DISALLOWED_TOOLS }),
                { log: agentLogName('implement') },
            )
            implementationReport = implementation.result

            if (await commitsAhead({ root: repo.root, base, branch }) === 0) {
                log('no commits: handing the ticket to a human')
                await commentOnIssue(issue.number, `Factory run made no commits on \`${branch}\`.\n\n${implementation.result}`, { cwd })
                await swapLabels(issue, { add: [LABELS.human], remove: [LABELS.working] }, { cwd })
                await finishRun(LABELS.human, 'no commits')

                return { outcome: LABELS.human, prUrl: null }
            }
        }

        let review = options.from === RESUME_STEPS.pr ? { verdict: NOT_REVIEWED, findings: [], report: `Not reviewed: the run was continued with --from ${RESUME_STEPS.pr}.` } : null
        let reworks = 0
        for (let attempt = 1; options.from !== RESUME_STEPS.pr; attempt++) {
            const checksStep = STEP_NAMES.checks(attempt)
            const checkFailures = attempt === 1 && options.from === RESUME_STEPS.review ? [] : await progress.track(
                checksStep,
                async () => (await failingChecks({ checks: allChecks(config), cwd: worktreePath, containerName: testContainer.containerName, timeoutMs: config.checkTimeoutMinutes * 60_000, runDir, attempt, log, progress, step: checksStep })).map(({ finding }) => finding),
                { statusOf: (failures) => (failures.length > 0 ? STEP_STATUSES.fail : STEP_STATUSES.pass) },
            )
            if (checkFailures.length > 0) {
                review = { verdict: REVIEW_VERDICTS.fail, findings: checkFailures, report: '' }
                log(`checks: ${checkFailures.length} failing, skipping the review`)
            } else {
                log(`reviewing with /matt-code-review on ${config.models.review} (attempt ${attempt})…`)
                const logName = `review-${attempt}`
                review = await progress.track(
                    STEP_NAMES.review(attempt),
                    async () => {
                        const reviewRun = await agentRun(logName, {
                            prompt: reviewPrompt({ issue, base }),
                            model: config.models.review,
                            permissionMode: READ_ONLY_PERMISSION_MODE,
                            allowedTools: REVIEW_ALLOWED_TOOLS,
                            jsonSchema: REVIEW_SCHEMA,
                        })

                        return parseReview(reviewRun.structuredOutput, join(runDir, agentLogName(logName)))
                    },
                    { log: agentLogName(logName), statusOf: (result) => (result.verdict === REVIEW_VERDICTS.pass ? STEP_STATUSES.pass : STEP_STATUSES.fail) },
                )
                log(`review: ${review.verdict}${review.findings.length ? ` (${review.findings.length} finding(s))` : ''}`)
            }
            if (review.verdict === REVIEW_VERDICTS.pass || reworks === config.maxReworks) {
                break
            }

            reworks++
            log(`rework ${reworks}/${config.maxReworks} with ${config.models.implement}…`)
            await progress.track(
                STEP_NAMES.rework(reworks, config.maxReworks),
                () => agentRun(`rework-${reworks}`, { prompt: reworkPrompt({ issue, findings: review.findings, checks: config.checks, slowChecks: config.slowChecks, inContainer: Boolean(config.container) }), model: config.models.implement, permissionMode: config.permissionMode, disallowedTools: CODING_DISALLOWED_TOOLS }),
                { log: agentLogName(`rework-${reworks}`) },
            )
        }

        log(`pushing ${branch}`)
        await progress.track(STEP_NAMES.push, () => pushBranch({ root: repo.root, branch }))
        log(`writing the PR body with /pr on ${config.models.pr}…`)
        const prBodyRun = await progress.track(
            STEP_NAMES.prBody,
            () =>
                agentRun('pr-body', {
                    prompt: prBodyPrompt({ issue, base, implementationReport, reviewReport: review.report || review.findings.join('\n') }),
                    model: config.models.pr,
                    permissionMode: READ_ONLY_PERMISSION_MODE,
                    allowedTools: PR_BODY_ALLOWED_TOOLS,
                    jsonSchema: PR_BODY_SCHEMA,
                }),
            { log: agentLogName('pr-body') },
        )
        const body = prBody({ issue, body: parsePrBody(prBodyRun.structuredOutput, join(runDir, agentLogName('pr-body'))), review, reworks, implementationReport })
        const prUrl = await progress.track(STEP_NAMES.draftPr, async () => {
            const existingPr = await findOpenPrForBranch(branch, { cwd })
            if (existingPr) {
                await editPrBody(existingPr.number, body, { cwd })
            }

            return existingPr?.url ?? createDraftPr({ base, branch, title: issue.title, body }, { cwd })
        })
        const report = `**${reviewHeader(review, reworks)}**${review.findings.length ? `\n\n${review.findings.map((finding) => `- ${finding}`).join('\n')}` : ''}`

        const passed = review.verdict === REVIEW_VERDICTS.pass
        await commentOnIssue(issue.number, `Factory run finished: ${prUrl}\n\n${report}`, { cwd })
        await swapLabels(issue, { add: [passed ? LABELS.done : LABELS.human], remove: [LABELS.working] }, { cwd })
        await finishRun(passed ? LABELS.done : LABELS.human, prUrl)
        log(`${passed ? 'done' : review.verdict === NOT_REVIEWED ? 'not reviewed, handed to a human' : 'review still failing, handed to a human'}: ${prUrl}`)

        return { outcome: passed ? LABELS.done : LABELS.human, prUrl }
    } catch (error) {
        await commentOnIssue(issue.number, `Factory run stopped: ${error.message}\n\nThe worktree is kept at \`${worktreePath}\`.`, { cwd }).catch(() => {})
        await swapLabels(issue, { add: [LABELS.human], remove: [LABELS.working] }, { cwd }).catch(() => {})
        await finishRun(STEP_STATUSES.error, error.message).catch(() => {})
        throw error
    } finally {
        await testContainer?.stop()
        watchLog.stop()
        await watchLog.done
    }
}
