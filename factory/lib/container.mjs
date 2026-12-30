import { realpathSync } from 'node:fs'
import { ERROR_CODES, FactoryError } from './constants.mjs'
import { run } from './shell.mjs'

/** Runs `$@` in its own session and leaves its group id behind, so a cancelled command can be killed from outside: killing `docker exec` leaves the command running. */
const RUN_IN_OWN_GROUP = 'exec setsid --wait sh -c \'echo $$ > "$0"; exec "$@"\' "$0" "$@"'

const groupFile = (id) => `/tmp/factory-${id}.pid`

const userSpec = () => `${process.getuid()}:${process.getgid()}`

export const containerNameFor = (issueNumber) => `factory-issue-${issueNumber}`

/** The worktree and the git directory keep their host paths, since a worktree's `.git` file points at an absolute path. */
export function containerArgs({ name, image, worktreePath, gitDir, memory, env, mounts }) {
    return [
        'run', '--detach', '--init', '--name', name,
        '--network', 'none',
        '--memory', memory,
        '--shm-size', '1g',
        '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges',
        '--user', userSpec(),
        '--env', 'HOME=/tmp',
        ...Object.entries(env).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
        '--volume', `${worktreePath}:${worktreePath}`,
        '--volume', `${gitDir}:${gitDir}:ro`,
        ...mounts.flatMap((mount) => ['--volume', `${mount}:ro`]),
        '--workdir', worktreePath,
        '--entrypoint', 'sleep',
        image, 'infinity',
    ]
}

export async function startContainer({ name, worktreePath, gitDir, container }) {
    await removeContainer(name)
    try {
        await run('docker', containerArgs({ name, worktreePath: realpathSync(worktreePath), gitDir, ...container }))
    } catch (error) {
        throw new FactoryError(ERROR_CODES.containerFailed, `couldn't start the test container from ${container.image}: ${error.message}`)
    }
}

export const removeContainer = (name) => run('docker', ['rm', '--force', name]).catch(() => {})

export const execArgs = ({ name, id, cwd, argv }) => ['exec', '--workdir', cwd, name, 'sh', '-c', RUN_IN_OWN_GROUP, groupFile(id), ...argv]

export const killArgv = (id) => ['sh', '-c', 'kill -KILL "-$(cat "$0")"', groupFile(id)]

export const killInContainer = ({ name, id }) => run('docker', ['exec', name, ...killArgv(id)]).catch(() => {})
