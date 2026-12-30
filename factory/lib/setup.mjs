import { setupArgs } from './container.mjs'
import { STEP_STATUSES } from './progress.mjs'
import { run, runShellCommand } from './shell.mjs'

export async function runSetup({ config, cwd, gitDir, log, progress, step }) {
    for (const commandLine of config.setup) {
        log(`setup: ${commandLine}`)
        await progress.record({ step, status: STEP_STATUSES.running, detail: commandLine })
        if (config.container) {
            await run('docker', setupArgs({ worktreePath: cwd, gitDir, container: config.container, commandLine }))
        } else {
            await runShellCommand(commandLine, { cwd, key: 'setup' })
        }
    }
}
