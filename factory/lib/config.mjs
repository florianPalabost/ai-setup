import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export const CONFIG_FILE = '.factory.json'

const DEFAULTS = Object.freeze({
    baseBranch: 'main',
    setup: [],
    checks: [],
    slowChecks: [],
    up: [],
    down: [],
    serve: '',
    standardsFile: 'CODING_STANDARDS.md',
    models: { implement: 'opus', review: 'sonnet', pr: 'sonnet', proof: 'sonnet', plan: 'sonnet' },
    permissionMode: 'auto',
    maxReworks: 2,
    agentTimeoutMinutes: 60,
    checkTimeoutMinutes: 20,
    sandbox: { allowWrite: [], denyRead: [] },
    container: null,
    proof: null,
    plan: { ignore: [] },
})

const CONTAINER_DEFAULTS = Object.freeze({
    memory: '4g',
    env: {},
    mounts: [],
    commands: ['php', 'composer'],
})

const PROOF_DEFAULTS = Object.freeze({
    paths: [],
    start: [],
    env: {},
})

export const allChecks = (config) => [...config.checks, ...config.slowChecks]

/**
 * @returns {Promise<typeof DEFAULTS & { path: string|null }>}
 */
export async function loadConfig(repoRoot, path = join(repoRoot, CONFIG_FILE)) {
    if (!existsSync(path)) {
        return { ...DEFAULTS, path: null }
    }

    const fromFile = JSON.parse(await readFile(path, 'utf8'))

    return {
        ...DEFAULTS,
        ...fromFile,
        models: { ...DEFAULTS.models, ...fromFile.models },
        sandbox: { ...DEFAULTS.sandbox, ...fromFile.sandbox },
        container: fromFile.container ? { ...CONTAINER_DEFAULTS, ...fromFile.container } : null,
        proof: fromFile.proof ? { ...PROOF_DEFAULTS, ...fromFile.proof } : null,
        plan: { ...DEFAULTS.plan, ...fromFile.plan },
        path,
    }
}
