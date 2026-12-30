import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { ERROR_CODES, FactoryError, PROOF_VERDICTS } from './constants.mjs'
import { proofContainerName, removeContainer, runCheckInContainer, startContainer, startInContainer } from './container.mjs'
import { matchesAny } from './paths.mjs'
import { startRelay } from './relay.mjs'

/** Git ignores it, and a script in it can import the project's own packages. */
export const PROOF_DIR = 'node_modules/.factory-proof'

/** What the proof agent types to run Node next to the app. Not `node`: `srt` itself needs the real one. */
export const APP_NODE = 'app-node'

export const PROOF_SKIPPED = Object.freeze({ verdict: null, summary: '', findings: [], screenshots: [] })

const SCREENSHOT_NAME = /^[\w-]+\.png$/
const READY_ATTEMPTS = 30
const READY_DELAY_MS = 1_000

export const needsProof = ({ proof, changedFiles }) => Boolean(proof) && changedFiles.some((file) => matchesAny(file, proof.paths))

export function parseProof(structuredOutput, logPath) {
    if (!Object.values(PROOF_VERDICTS).includes(structuredOutput?.verdict)) {
        throw new FactoryError(ERROR_CODES.invalidProof, `the proof returned no valid verdict (log: ${logPath})`)
    }

    return {
        verdict: structuredOutput.verdict,
        summary: structuredOutput.summary ?? '',
        findings: structuredOutput.findings ?? [],
        screenshots: structuredOutput.screenshots ?? [],
    }
}

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

async function waitForApp({ inContainer, url }) {
    const probe = `node -e 'fetch(process.argv[1]).then((response) => process.exit(response.status < 500 ? 0 : 1), () => process.exit(1))' '${url}'`
    for (let attempt = 0; attempt < READY_ATTEMPTS; attempt++) {
        if ((await inContainer(probe)).passed) {
            return
        }
        await sleep(READY_DELAY_MS)
    }
    throw new FactoryError(ERROR_CODES.appNotStarted, `the app didn't answer at ${url}`)
}

/**
 * Starts the ticket's app in a container of its own, which has network so the change can call the real external APIs.
 * @returns {Promise<{ agentEnv: Record<string, string>, allowWrite: string[], stop: () => Promise<void> }>}
 */
export async function startProofApp({ repo, issueNumber, worktreePath, config, runDir }) {
    const { proof, container } = config
    const containerName = proofContainerName(issueNumber)
    const timeoutMs = config.checkTimeoutMinutes * 60_000
    const inContainer = (commandLine) => runCheckInContainer(commandLine, { containerName, cwd: worktreePath, timeoutMs, outputPath: join(runDir, 'proof-app.log') })

    await rm(join(worktreePath, PROOF_DIR), { recursive: true, force: true })
    await mkdir(join(worktreePath, PROOF_DIR), { recursive: true })
    await startContainer({ name: containerName, worktreePath, gitDir: repo.gitDir, container: { ...container, env: { ...container.env, ...proof.env } }, network: 'bridge' })
    try {
        for (const commandLine of proof.start) {
            const { passed, output } = await inContainer(commandLine)
            if (!passed) {
                throw new FactoryError(ERROR_CODES.appNotStarted, `\`${commandLine}\` failed: ${output.trimEnd().split('\n').slice(-5).join('\n')}`)
            }
        }
        await startInContainer({ containerName, cwd: worktreePath, commandLine: proof.serve })
        await waitForApp({ inContainer, url: proof.url })
        const relay = await startRelay({ containerName, worktreePath, commands: container.commands, aliases: { [APP_NODE]: 'node' }, timeoutMs })

        return {
            agentEnv: { ...container.env, ...relay.env, PATH: `${relay.bin}:${process.env.PATH}` },
            allowWrite: [relay.requests],
            async stop() {
                await relay.stop()
                await removeContainer(containerName)
            },
        }
    } catch (error) {
        await removeContainer(containerName)
        throw error
    }
}

/** Keeps the screenshots with the run's logs. The agent names them, so anything but a plain PNG name is dropped. */
export async function collectScreenshots({ worktreePath, runDir, screenshots }) {
    const kept = []
    await mkdir(join(runDir, 'proof'), { recursive: true })
    for (const { file, caption } of screenshots) {
        const name = basename(file)
        const source = join(worktreePath, PROOF_DIR, name)
        if (!SCREENSHOT_NAME.test(name) || !existsSync(source)) {
            continue
        }
        const target = `${randomUUID().slice(0, 8)}-${name}`
        await copyFile(source, join(runDir, 'proof', target))
        kept.push({ path: `./proof/${target}`, caption: caption.replace(/[[\]\n]/g, ' ') })
    }

    return kept
}

export function proofSection({ verdict, summary, screenshots }) {
    if (verdict === null) {
        return ''
    }

    return [`## Checked in the running app: ${verdict}`, summary, ...screenshots.map(({ path, caption }) => `![${caption}](${path})`)].join('\n\n')
}
