import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { allChecks } from './config.mjs'
import { baselineContainerName, removeContainer, runCheckInContainer, startContainer } from './container.mjs'
import { STEP_STATUSES } from './progress.mjs'
import { runCheckCommand } from './shell.mjs'
import { runSetup } from './setup.mjs'
import { addDetachedWorktree, baselineWorktreePathFor, fetchBase, removeWorktree } from './worktree.mjs'

const CHECK_OUTPUT_TAIL_LINES = 40

const tail = (text, lines) => text.trimEnd().split('\n').slice(-lines).join('\n')

const lastLines = (output) => `\`\`\`\n${tail(output, CHECK_OUTPUT_TAIL_LINES)}\n\`\`\``

/**
 * A failing check that has a retry command gets a second chance: on a busy machine, browser tests time out for reasons of their own.
 * @returns {Promise<{ failures: { command: string, finding: string }[], flaky: string[] }>} `flaky`: the checks that passed only when retried
 */
export async function runChecks({ checks, retries = {}, cwd, containerName = null, timeoutMs, runDir, attempt, log, progress, step }) {
    const runCheck = async (command, logPath) => {
        await progress.record({ step, status: STEP_STATUSES.running, detail: command })
        const result = containerName ? await runCheckInContainer(command, { containerName, cwd, timeoutMs, outputPath: logPath }) : await runCheckCommand(command, { cwd, timeoutMs })
        await writeFile(logPath, `$ ${command}\n\n${result.output}`)

        return result
    }

    const failures = []
    const flaky = []
    for (const [index, command] of checks.entries()) {
        log(`check: ${command}`)
        const logName = `checks-${attempt}-${index + 1}`
        const { passed, output } = await runCheck(command, join(runDir, `${logName}.log`))
        if (passed) {
            continue
        }

        const finding = `Automated check \`${command}\` fails. Last lines of its output:\n${lastLines(output)}`
        if (!retries[command]) {
            failures.push({ command, finding })
            continue
        }

        log(`failed, running its failed tests again: ${command}`)
        const retry = await runCheck(retries[command], join(runDir, `${logName}-retry.log`))
        if (retry.passed) {
            log(`flaky: ${command} passed the second time (${logName}.log has the first)`)
            flaky.push(command)
        } else {
            failures.push({ command, finding: `${finding}\nIts failed tests fail again on their own:\n${lastLines(retry.output)}` })
        }
    }

    return { failures, flaky }
}

export const baselineCachePath = (gitDir, sha) => join(gitDir, 'factory', `baseline-${sha}.json`)

async function cachedBaseline(path, checks) {
    if (!existsSync(path)) {
        return null
    }
    const cached = JSON.parse(await readFile(path, 'utf8'))

    return JSON.stringify(cached.checks) === JSON.stringify(checks) ? cached : null
}

/**
 * @returns {Promise<{ sha: string, checks: string[], failing: string[], flaky: string[], runDir: string, cached: boolean }>}
 */
export async function baselineChecks({ repo, config, runDir, log, progress, step }) {
    const sha = await fetchBase({ root: repo.root, base: config.baseBranch })
    const cachePath = baselineCachePath(repo.gitDir, sha)
    const cached = await cachedBaseline(cachePath, allChecks(config))
    if (cached) {
        log(`baseline: origin/${config.baseBranch} (${sha.slice(0, 7)}) already checked`)

        return { ...cached, cached: true }
    }

    const path = baselineWorktreePathFor(repo.root, sha)
    log(`baseline: checking origin/${config.baseBranch} (${sha.slice(0, 7)}) in ${path}`)
    await addDetachedWorktree({ root: repo.root, path, ref: sha })
    const containerName = config.container ? baselineContainerName(sha) : null
    let failures
    let flaky
    try {
        await runSetup({ config, cwd: path, gitDir: repo.gitDir, log, progress, step })
        if (containerName) {
            await startContainer({ name: containerName, worktreePath: path, gitDir: repo.gitDir, container: config.container })
        }
        ;({ failures, flaky } = await runChecks({ checks: allChecks(config), retries: config.retries, cwd: path, containerName, timeoutMs: config.checkTimeoutMinutes * 60_000, runDir, attempt: 'baseline', log, progress, step }))
    } finally {
        if (containerName) {
            await removeContainer(containerName)
        }
        await removeWorktree({ root: repo.root, path })
    }

    const result = { sha, checks: allChecks(config), failing: failures.map(({ command }) => command), flaky, runDir, checkedAt: new Date().toISOString() }
    await writeFile(cachePath, `${JSON.stringify(result, null, 2)}\n`)

    return { ...result, cached: false }
}
