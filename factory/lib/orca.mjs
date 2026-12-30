import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { run } from './shell.mjs'

/** The columns of Orca's workspace board. */
export const WORKSPACE_STATUSES = Object.freeze({
    inProgress: 'in-progress',
    inReview: 'in-review',
})

const orcaCli = () => {
    const path = process.env.ORCA_CLI_COMMAND ?? join(homedir(), '.orca', 'cli', 'bin', 'orca')

    return existsSync(path) ? path : null
}

/**
 * Shows a ticket's progress on its workspace in Orca, which lists every worktree of the repo by itself.
 * Orca may be closed or missing, so a failure here never stops a run.
 */
export function workspaceReporter({ path, cli = orcaCli(), execute = run }) {
    return async ({ issue, pr, status, comment }) => {
        if (!cli) {
            return
        }
        const args = ['worktree', 'set', '--worktree', `path:${path}`]
        const options = { '--issue': issue, '--pr': pr, '--workspace-status': status, '--comment': comment }
        Object.entries(options).filter(([, value]) => value !== undefined).forEach(([name, value]) => args.push(name, String(value)))
        await execute(cli, args, { timeoutMs: 10_000 }).catch(() => {})
    }
}
