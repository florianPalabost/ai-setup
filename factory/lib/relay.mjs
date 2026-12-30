import { constants, realpathSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, open, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { CONTAINER_EXIT_CODES, killInContainer, spawnInContainer } from './container.mjs'

const POLL_MS = 50
const MAX_REQUEST_BYTES = 128 * 1024
const REQUEST_NAME = /^([a-z0-9-]{1,64})\.request$/
const CLIENT = new URL('../bin/relay-client', import.meta.url).pathname

const relayRoot = () => join(homedir(), '.cache', 'factory')

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

/** The agent writes this file, so a symlink or a fifo in its place is refused rather than followed. */
async function readRequest(path) {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
        const stats = await file.stat()
        if (!stats.isFile() || stats.size > MAX_REQUEST_BYTES) {
            return null
        }
        const [cwd, ...argv] = (await file.readFile('utf8')).split('\0').slice(0, -1)

        return cwd && argv.length > 0 ? { cwd, argv } : null
    } finally {
        await file.close()
    }
}

function directoryInside(root, cwd) {
    try {
        const path = realpathSync(cwd)

        return path === root || path.startsWith(root + sep) ? path : null
    } catch {
        return null
    }
}

/**
 * Lets a sandboxed agent run commands in the test container without reaching Docker.
 * `requests` is the only directory the agent may write; it can read `responses` but not write there.
 * `aliases` maps a name the agent types to the command it runs in the container.
 * @returns {Promise<{ requests: string, bin: string, env: Record<string, string>, stop: () => Promise<void> }>}
 */
export async function startRelay({ containerName, worktreePath, commands, aliases = {}, timeoutMs, execute = spawnInContainer }) {
    const root = realpathSync(worktreePath)
    await mkdir(relayRoot(), { recursive: true })
    const dir = await mkdtemp(join(relayRoot(), 'relay-'))
    const requests = join(dir, 'requests')
    const responses = join(dir, 'responses')
    const bin = join(dir, 'bin')
    await Promise.all([requests, responses, bin].map((path) => mkdir(path)))
    const allowed = [...commands, ...Object.keys(aliases)]
    for (const command of allowed) {
        await copyFile(CLIENT, join(bin, command))
        await chmod(join(bin, command), 0o755)
    }

    const running = new Map()
    const seen = new Set()
    let stopping = false

    async function respond(id, exitCode, message = null) {
        if (message !== null) {
            await writeFile(join(responses, `${id}.output`), `${message}\n`)
        }
        await writeFile(join(responses, `${id}.partial`), `${exitCode}\n`)
        await rename(join(responses, `${id}.partial`), join(responses, `${id}.exit`))
    }

    async function handle(id, path) {
        const request = await readRequest(path).catch(() => null)
        const cwd = request && directoryInside(root, request.cwd)
        if (!cwd || !allowed.includes(request.argv[0])) {
            await respond(id, CONTAINER_EXIT_CODES.refused, `factory relay: refused. Only ${allowed.join(', ')} can run in the test container, from inside the worktree.`)
            return
        }
        const [command, ...args] = request.argv
        const exitCode = await execute({ containerName, id, cwd, argv: [Object.hasOwn(aliases, command) ? aliases[command] : command, ...args], outputPath: join(responses, `${id}.output`), timeoutMs })
        await respond(id, exitCode)
    }

    async function poll() {
        while (!stopping) {
            const names = await readdir(requests).catch(() => [])
            for (const name of names) {
                const id = REQUEST_NAME.exec(name)?.[1]
                if (id && !seen.has(id)) {
                    seen.add(id)
                    running.set(id, handle(id, join(requests, name)).finally(() => running.delete(id)))
                }
                if (name.endsWith('.cancel') && running.has(name.slice(0, -'.cancel'.length)) && !seen.has(name)) {
                    seen.add(name)
                    await killInContainer({ name: containerName, id: name.slice(0, -'.cancel'.length) })
                }
            }
            await sleep(POLL_MS)
        }
    }

    const polling = poll()

    return {
        requests,
        bin,
        env: { FACTORY_RELAY: dir },
        async stop() {
            stopping = true
            await polling
            await Promise.all([...running.keys()].map((id) => killInContainer({ name: containerName, id })))
            await Promise.allSettled(running.values())
            await rm(dir, { recursive: true, force: true })
        },
    }
}
