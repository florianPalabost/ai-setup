import { existsSync } from 'node:fs'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { baselineCachePath, baselineChecks, runChecks } from './checks.mjs'
import { agentLogName, runClaude, transcriptResult, sandboxSettings, writeSandboxSettings } from './agent.mjs'
import { allChecks } from './config.mjs'
import { containerNameFor, removeContainer, startContainer } from './container.mjs'
import { ERROR_CODES, FactoryError, LABELS, NOT_THE_TICKETS_FAULT, AXIS_STATUSES, PROOF_VERDICTS, RESUME_STEPS, REVIEW_AXES, REVIEW_VERDICTS, STOPPED_RUN_PREFIX, branchForIssue } from './constants.mjs'
import { RUN_STEP, STEP_NAMES, STEP_STATUSES, issueRunsDir, latestRun, progressRecorder } from './progress.mjs'
import { commentOnIssue, publishPr, repoUrlOf, swapLabels, viewIssue } from './github.mjs'
import { CODING_DISALLOWED_TOOLS, PROOF_ALLOWED_TOOLS, PROOF_SCHEMA, PR_BODY_ALLOWED_TOOLS, PR_BODY_SCHEMA, REVIEW_ALLOWED_TOOLS, REVIEW_SCHEMA, implementPrompt, prBodyPrompt, proofPrompt, reviewPrompt, reworkPrompt } from './prompts.mjs'
import { writeWatchLog } from './session.mjs'
import { WORKSPACE_STATUSES, workspaceReporter } from './orca.mjs'
import { PROOF_SKIPPED, collectScreenshots, needsProof, parseProof, proofSection, startProofApp } from './proof.mjs'
import { startRelay } from './relay.mjs'
import { runSetup } from './setup.mjs'
import { promptToReachOrigin, changedFiles, commitsAhead, prepareWorktree, pushBranch, trackedChanges, worktreePathFor } from './worktree.mjs'

const READ_ONLY_PERMISSION_MODE = 'dontAsk'

const STARTING_LABELS = [LABELS.ready, LABELS.done, LABELS.human]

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

/** @returns {string[]} the factory labels the ticket gets once its run has stopped on this error */
export const labelsAfterError = (error, labelsBefore) => (NOT_THE_TICKETS_FAULT.includes(error.code) ? labelsBefore.filter((label) => STARTING_LABELS.includes(label)) : [LABELS.human])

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

/** Tries the change in the running app. An app that can't start is the factory's problem, not the ticket's, so it hands over instead of asking for a rework. */
async function proveChange({ repo, issue, config, worktreePath, base, runDir, attempt, runAgent, log }) {
    const logName = `proof-${attempt}`
    let app
    try {
        app = await startProofApp({ repo, issueNumber: issue.number, worktreePath, config, runDir })
    } catch (error) {
        log(`proof: ${error.message}`)

        return { ...PROOF_SKIPPED, verdict: PROOF_VERDICTS.unproven, summary: `The app couldn't be started, so nobody has seen this change work: ${error.message}` }
    }
    try {
        const proofRun = await runAgent(logName, app, { prompt: proofPrompt({ issue, base, proof: config.proof }), model: config.models.proof, permissionMode: READ_ONLY_PERMISSION_MODE, allowedTools: PROOF_ALLOWED_TOOLS, jsonSchema: PROOF_SCHEMA })
        const proof = parseProof(proofRun.structuredOutput, join(runDir, agentLogName(logName)))
        const changes = await trackedChanges(worktreePath)
        if (changes !== '') {
            throw new FactoryError(ERROR_CODES.invalidProof, `the proof changed the branch's files, so it can't be trusted:\n${changes}`)
        }

        return { ...proof, screenshots: await collectScreenshots({ worktreePath, runDir, screenshots: proof.screenshots }) }
    } finally {
        await app.stop()
    }
}

const checksSection = (checks, flaky) => `<details>\n<summary>${checks.length} checks passed on this machine</summary>\n\n${checks.map((check) => `- \`${check}\`${flaky.includes(check) ? ' (flaky: some tests failed, then passed when run again)' : ''}`).join('\n')}\n</details>`

function prBody({ issue, body, review, reworks, implementationReport, proof, passedChecks, flakyChecks }) {
    return [
        `Closes #${issue.number}`,
        body,
        proofSection(proof),
        passedChecks.length > 0 ? checksSection(passedChecks, flakyChecks) : '',
        `<details>\n<summary>${reviewHeader(review, reworks)}</summary>\n\n${review.report || review.findings.map((finding) => `- ${finding}`).join('\n')}\n</details>`,
        `<details>\n<summary>Implementer's report</summary>\n\n${implementationReport}\n</details>`,
    ].filter(Boolean).join('\n\n')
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
        log(`dry run: would label ${LABELS.working} and continue from ${options.from} in the existing worktree, then push, write the body with /pr (${config.models.pr}) and open or update the PR into ${base}`)

        return { dryRun: true }
    }
    if (options.dryRun) {
        log(`dry run: would label ${LABELS.working}, run the checks on ${base} once per base commit, set up the worktree (${config.setup.length} setup command(s)), /implement with ${config.models.implement}, run ${allChecks(config).length} check(s) and /matt-code-review with ${config.models.review} (≤${config.maxReworks} rework), push, write the body with /pr (${config.models.pr}) and open a PR into ${base}`)
        log(options.sandbox ? `srt settings:\n${JSON.stringify(settingsWith([]), null, 2)}` : 'no sandbox: claude runs directly on the host')

        return { dryRun: true }
    }

    log('checking that origin accepts this machine (ssh may ask for your key passphrase now, not at the push)')
    if (!promptToReachOrigin({ root: cwd })) {
        throw new FactoryError(ERROR_CODES.remoteUnreachable, "can't reach origin with git, so the branch couldn't be pushed: load your ssh key (ssh-add) or fix the remote's credentials, then run again")
    }

    await mkdir(runDir, { recursive: true })
    const progress = progressRecorder(runDir)
    const reportToOrca = workspaceReporter({ path: worktreePath })
    const finishRun = (status, detail) => progress.record({ step: RUN_STEP, status, detail })
    await progress.record({ step: RUN_STEP, status: STEP_STATUSES.running, pid: process.pid })
    const labelsBefore = issue.labels
    await swapLabels(issue, { add: [LABELS.working], remove: STARTING_LABELS }, { cwd })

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

        await reportToOrca({ issue: issue.number, status: WORKSPACE_STATUSES.inProgress, comment: 'factory: implementing' })
        testContainer = await startTestContainer({ repo, issueNumber: issue.number, worktreePath, config })
        let settingsPath = null
        if (options.sandbox) {
            settingsPath = join(runDir, 'srt-settings.json')
            await writeSandboxSettings(settingsPath, settingsWith(testContainer.allowWrite))
        }
        log(`run logs in ${runDir}`)
        const agentRun = async (name, fields) => {
            await reportToOrca({ comment: `factory: ${name}` })

            return runInSandbox(name, testContainer.agentEnv, settingsPath, fields)
        }
        const runInSandbox = (name, env, settings, fields) => runClaude({ cwd: worktreePath, env, settingsPath: settings, timeoutMinutes: config.agentTimeoutMinutes, logPath: join(runDir, agentLogName(name)), ...fields })

        const proofAgentRun = async (name, app, fields) => {
            await reportToOrca({ comment: `factory: ${name}` })
            let proofSettingsPath = null
            if (options.sandbox) {
                proofSettingsPath = join(runDir, 'srt-proof-settings.json')
                await writeSandboxSettings(proofSettingsPath, settingsWith(app.allowWrite))
            }

            return runInSandbox(name, app.agentEnv, proofSettingsPath, fields)
        }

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
        let proof = PROOF_SKIPPED
        let passedChecks = []
        let flakyChecks = []
        for (let attempt = 1; options.from !== RESUME_STEPS.pr; attempt++) {
            const checksStep = STEP_NAMES.checks(attempt)
            const skipChecks = attempt === 1 && options.from === RESUME_STEPS.review
            const { failures: checkFailures, flaky } = skipChecks ? { failures: [], flaky: [] } : await progress.track(
                checksStep,
                () => runChecks({ checks: allChecks(config), retries: config.retries, cwd: worktreePath, containerName: testContainer.containerName, timeoutMs: config.checkTimeoutMinutes * 60_000, runDir, attempt, log, progress, step: checksStep }),
                { statusOf: ({ failures }) => (failures.length > 0 ? STEP_STATUSES.fail : STEP_STATUSES.pass) },
            )
            flakyChecks = flaky
            passedChecks = skipChecks || checkFailures.length > 0 ? [] : allChecks(config)
            proof = PROOF_SKIPPED
            if (checkFailures.length === 0 && config.container && needsProof({ proof: config.proof, changedFiles: await changedFiles({ root: repo.root, base, branch }) })) {
                log(`trying the change in the running app on ${config.models.proof} (attempt ${attempt})…`)
                proof = await progress.track(STEP_NAMES.proof(attempt), () => proveChange({ repo, issue, config, worktreePath, base, runDir, attempt, runAgent: proofAgentRun, log }), {
                    log: agentLogName(`proof-${attempt}`),
                    statusOf: ({ verdict }) => (verdict === PROOF_VERDICTS.proven ? STEP_STATUSES.pass : STEP_STATUSES.fail),
                })
                log(`proof: ${proof.verdict}`)
            }
            if (checkFailures.length > 0) {
                review = { verdict: REVIEW_VERDICTS.fail, findings: checkFailures.map(({ finding }) => finding), report: '' }
                log(`checks: ${checkFailures.length} failing, skipping the review`)
            } else if (proof.verdict === PROOF_VERDICTS.broken) {
                review = { verdict: REVIEW_VERDICTS.fail, findings: proof.findings.length > 0 ? proof.findings : [proof.summary], report: '' }
                log('the change is broken in the running app, skipping the review')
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
                    prompt: prBodyPrompt({ issue, base, implementationReport, reviewReport: review.report || review.findings.join('\n'), passedChecks }),
                    model: config.models.pr,
                    permissionMode: READ_ONLY_PERMISSION_MODE,
                    allowedTools: PR_BODY_ALLOWED_TOOLS,
                    jsonSchema: PR_BODY_SCHEMA,
                }),
            { log: agentLogName('pr-body') },
        )
        const body = prBody({ issue, body: parsePrBody(prBodyRun.structuredOutput, join(runDir, agentLogName('pr-body'))), review, reworks, implementationReport, proof, passedChecks, flakyChecks })
        const passed = review.verdict === REVIEW_VERDICTS.pass && proof.verdict !== PROOF_VERDICTS.unproven
        const prUrl = await progress.track(STEP_NAMES.draftPr, async () => {
            const bodyPath = join(runDir, 'pr-body.md')
            await writeFile(bodyPath, body)

            return publishPr({ repoUrl: repoUrlOf(issue), base, branch, title: issue.title, bodyPath, attachments: proof.screenshots.map(({ path }) => path), draft: !passed })
        })
        const report = `**${reviewHeader(review, reworks)}**${proof.verdict === PROOF_VERDICTS.unproven ? `\n\nNot seen working in the app: ${proof.summary}` : ''}${review.findings.length ? `\n\n${review.findings.map((finding) => `- ${finding}`).join('\n')}` : ''}`

        await reportToOrca({ pr: prUrl.split('/').pop(), status: WORKSPACE_STATUSES.inReview, comment: passed ? 'factory: ready for your review' : 'factory: needs you' })
        await commentOnIssue(issue.number, `Factory run finished: ${prUrl}\n\n${report}`, { cwd })
        await swapLabels(issue, { add: [passed ? LABELS.done : LABELS.human], remove: [LABELS.working] }, { cwd })
        await finishRun(passed ? LABELS.done : LABELS.human, prUrl)
        log(`${passed ? 'done' : review.verdict === NOT_REVIEWED ? 'not reviewed, handed to a human' : proof.verdict === PROOF_VERDICTS.unproven ? 'not seen working in the app, handed to a human' : 'review still failing, handed to a human'}: ${prUrl}`)

        return { outcome: passed ? LABELS.done : LABELS.human, prUrl }
    } catch (error) {
        await reportToOrca({ comment: `factory: stopped, ${error.message.split('\n')[0].slice(0, 120)}` })
        if (!NOT_THE_TICKETS_FAULT.includes(error.code)) {
            await commentOnIssue(issue.number, `${STOPPED_RUN_PREFIX} ${error.message}${existsSync(worktreePath) ? `\n\nThe worktree is kept at \`${worktreePath}\`.` : ''}`, { cwd }).catch(() => {})
        }
        await swapLabels(issue, { add: labelsAfterError(error, labelsBefore), remove: [LABELS.working] }, { cwd }).catch(() => {})
        await finishRun(STEP_STATUSES.error, error.message).catch(() => {})
        throw error
    } finally {
        await testContainer?.stop()
        watchLog.stop()
        await watchLog.done
    }
}
