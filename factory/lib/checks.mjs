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

/**
 * @returns {Promise<{ command: string, finding: string }[]>} one entry per failing check
 */
export async function failingChecks({ checks, cwd, containerName = null, timeoutMs, runDir, attempt, log, progress, step }) {
    const failures = []
    for (const [index, command] of checks.entries()) {
        log(`check: ${command}`)
        await progress.record({ step, status: STEP_STATUSES.running, detail: command })
        const logPath = join(runDir, `checks-${attempt}-${index + 1}.log`)
        const { passed, output } = containerName ? await runCheckInContainer(command, { containerName, cwd, timeoutMs, outputPath: logPath }) : await runCheckCommand(command, { cwd, timeoutMs })
        await writeFile(logPath, `$ ${command}\n\n${output}`)
        if (!passed) {
            failures.push({ command, finding: `Automated check \`${command}\` fails. Last lines of its output:\n\`\`\`\n${tail(output, CHECK_OUTPUT_TAIL_LINES)}\n\`\`\`` })
        }
    }

    return failures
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
 * @returns {Promise<{ sha: string, checks: string[], failing: string[], runDir: string, cached: boolean }>}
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
    try {
        await runSetup({ config, cwd: path, gitDir: repo.gitDir, log, progress, step })
        if (containerName) {
            await startContainer({ name: containerName, worktreePath: path, gitDir: repo.gitDir, container: config.container })
        }
        failures = await failingChecks({ checks: allChecks(config), cwd: path, containerName, timeoutMs: config.checkTimeoutMinutes * 60_000, runDir, attempt: 'baseline', log, progress, step })
    } finally {
        if (containerName) {
            await removeContainer(containerName)
        }
        await removeWorktree({ root: repo.root, path })
    }

    const result = { sha, checks: allChecks(config), failing: failures.map(({ command }) => command), runDir, checkedAt: new Date().toISOString() }
    await writeFile(cachePath, `${JSON.stringify(result, null, 2)}\n`)

    return { ...result, cached: false }
}
