import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createWriteStream, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { ERROR_CODES, FactoryError } from './constants.mjs'
import { run } from './shell.mjs'

/** Runs `$@` in its own session and leaves its group id behind, so a cancelled command can be killed from outside: killing `docker exec` leaves the command running. */
const RUN_IN_OWN_GROUP = 'exec setsid --wait sh -c \'echo $$ > "$0"; exec "$@"\' "$0" "$@"'

export const CONTAINER_EXIT_CODES = Object.freeze({
    timedOut: 124,
    refused: 126,
})

const groupFile = (id) => `/tmp/factory-${id}.pid`

const expandHome = (path) => path.replace(/^~(?=\/)/, homedir())

const userSpec = () => `${process.getuid()}:${process.getgid()}`

export const containerNameFor = (issueNumber) => `factory-issue-${issueNumber}`

export const proofContainerName = (issueNumber) => `factory-proof-${issueNumber}`

export const baselineContainerName = (sha) => `factory-baseline-${sha.slice(0, 12)}`

/** The worktree and the git directory keep their host paths, since a worktree's `.git` file points at an absolute path. */
export function containerArgs({ name, image, worktreePath, gitDir, memory, env, mounts, network = 'none' }) {
    return [
        'run', '--detach', '--init', '--name', name,
        '--network', network,
        '--memory', memory,
        '--shm-size', '1g',
        '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges',
        '--user', userSpec(),
        '--env', 'HOME=/tmp',
        ...Object.entries(env).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
        '--volume', `${worktreePath}:${worktreePath}`,
        '--volume', `${gitDir}:${gitDir}:ro`,
        ...mounts.flatMap((mount) => ['--volume', `${expandHome(mount)}:ro`]),
        '--workdir', worktreePath,
        '--entrypoint', 'sleep',
        image, 'infinity',
    ]
}

export async function startContainer({ name, worktreePath, gitDir, container, network }) {
    await removeContainer(name)
    try {
        await run('docker', containerArgs({ name, worktreePath: realpathSync(worktreePath), gitDir, network, ...container }))
    } catch (error) {
        throw new FactoryError(ERROR_CODES.containerFailed, `couldn't start the test container from ${container.image}: ${error.message}`)
    }
}

/** Setup needs the network to download packages, so it runs in a container of its own that is removed afterwards. */
export const setupArgs = ({ worktreePath, gitDir, container, commandLine }) => [
    'run', '--rm', '--init',
    '--user', userSpec(),
    '--env', 'HOME=/tmp',
    ...Object.entries(container.env).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
    '--volume', `${worktreePath}:${worktreePath}`,
    '--volume', `${gitDir}:${gitDir}:ro`,
    '--workdir', worktreePath,
    '--entrypoint', 'sh',
    container.image, '-c', commandLine,
]

export const removeContainer = (name) => run('docker', ['rm', '--force', name]).catch(() => {})

export const execArgs = ({ name, id, cwd, argv }) => ['exec', '--workdir', cwd, name, 'sh', '-c', RUN_IN_OWN_GROUP, groupFile(id), ...argv]

export const killArgv = (id) => ['sh', '-c', 'kill -KILL "-$(cat "$0")"', groupFile(id)]

export const killInContainer = ({ name, id }) => run('docker', ['exec', name, ...killArgv(id)]).catch(() => {})

/** For a server: returns at once and leaves it running until the container is removed. */
export const startInContainer = ({ containerName, cwd, commandLine }) => run('docker', ['exec', '--detach', '--workdir', cwd, containerName, 'sh', '-c', commandLine])

export function spawnInContainer({ containerName, id, cwd, argv, outputPath, timeoutMs }) {
    return new Promise((resolve) => {
        const output = createWriteStream(outputPath)
        const child = spawn('docker', execArgs({ name: containerName, id, cwd, argv }), { stdio: ['ignore', 'pipe', 'pipe'] })
        let timedOut = false
        const timer = setTimeout(() => {
            timedOut = true
            killInContainer({ name: containerName, id })
        }, timeoutMs)
        child.stdout.on('data', (chunk) => output.write(chunk))
        child.stderr.on('data', (chunk) => output.write(chunk))
        child.on('error', (error) => output.write(`factory: ${error.message}\n`))
        child.on('close', (exitCode) => {
            clearTimeout(timer)
            if (timedOut) {
                output.write(`\nfactory: stopped after ${Math.round(timeoutMs / 60_000)} min\n`)
            }
            output.end(() => resolve(timedOut ? CONTAINER_EXIT_CODES.timedOut : (exitCode ?? 1)))
        })
    })
}

export async function runCheckInContainer(commandLine, { containerName, cwd, timeoutMs, outputPath }) {
    const exitCode = await spawnInContainer({ containerName, id: `check-${randomUUID()}`, cwd, argv: ['sh', '-c', commandLine], outputPath, timeoutMs })

    return { passed: exitCode === 0, output: await readFile(outputPath, 'utf8') }
}
