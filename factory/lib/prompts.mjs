import { AXIS_STATUSES, PROOF_VERDICTS, REVIEW_AXES, REVIEW_VERDICTS, STOPPED_RUN_PREFIX } from './constants.mjs'
import { APP_NODE, PROOF_DIR } from './proof.mjs'

export const REVIEW_SCHEMA = Object.freeze({
    type: 'object',
    properties: {
        verdict: { type: 'string', enum: Object.values(REVIEW_VERDICTS) },
        findings: { type: 'array', items: { type: 'string' } },
        report: { type: 'string' },
        axes: {
            type: 'object',
            properties: Object.fromEntries(REVIEW_AXES.map((axis) => [axis, { type: 'string', enum: Object.values(AXIS_STATUSES) }])),
            required: REVIEW_AXES,
        },
    },
    required: ['verdict', 'findings', 'report', 'axes'],
})

export const PR_BODY_SCHEMA = Object.freeze({
    type: 'object',
    properties: {
        body: { type: 'string' },
    },
    required: ['body'],
})

export const PROOF_SCHEMA = Object.freeze({
    type: 'object',
    properties: {
        verdict: { type: 'string', enum: Object.values(PROOF_VERDICTS) },
        summary: { type: 'string' },
        findings: { type: 'array', items: { type: 'string' } },
        screenshots: {
            type: 'array',
            items: {
                type: 'object',
                properties: { file: { type: 'string' }, caption: { type: 'string' } },
                required: ['file', 'caption'],
            },
        },
    },
    required: ['verdict', 'summary', 'findings', 'screenshots'],
})

export const PLAN_SCHEMA = Object.freeze({
    type: 'object',
    properties: {
        tickets: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    number: { type: 'integer' },
                    files: { type: 'array', items: { type: 'string' } },
                    dependsOn: { type: 'array', items: { type: 'integer' } },
                },
                required: ['number', 'files', 'dependsOn'],
            },
        },
    },
    required: ['tickets'],
})

const READ_ONLY_GIT_COMMANDS = ['git diff', 'git log', 'git show', 'git rev-parse']
/** Each git command also as `rtk git …`, the form global/RTK.md asks agents to use. */
const READ_ONLY_TOOLS = ['Read', 'Grep', 'Glob', ...READ_ONLY_GIT_COMMANDS.flatMap((command) => [`Bash(${command} *)`, `Bash(rtk ${command} *)`])]

/** Read-only tools plus the Skill and Agent tools /matt-code-review needs for its two parallel sub-agents; it runs under dontAsk, so anything else is refused. */
export const REVIEW_ALLOWED_TOOLS = Object.freeze([...READ_ONLY_TOOLS, 'Skill', 'Agent'])

export const PR_BODY_ALLOWED_TOOLS = Object.freeze([...READ_ONLY_TOOLS, 'Skill'])

/** The proof writes its browser scripts in one ignored folder and can't touch the code it is judging. */
export const PROOF_ALLOWED_TOOLS = Object.freeze([...READ_ONLY_TOOLS, `Edit(${PROOF_DIR}/**)`, `Bash(${APP_NODE} *)`, 'Bash(php artisan *)'])

export const PLAN_ALLOWED_TOOLS = Object.freeze(READ_ONLY_TOOLS)

/** In `claude -p` these let the agent go idle until a wake-up, and the step's time budget runs out while it waits. */
export const CODING_DISALLOWED_TOOLS = Object.freeze(['ScheduleWakeup', 'CronCreate', 'Monitor'])

/** Why an earlier run stopped says nothing about the ticket, and is out of date by the next run. */
const isStoppedRun = ({ body }) => body.startsWith(STOPPED_RUN_PREFIX)

function ticketSection(issue) {
    const comments = issue.comments.filter((comment) => !isStoppedRun(comment)).map((comment) => `**${comment.author}:**\n${comment.body}`).join('\n\n---\n\n')

    return [
        `# Ticket #${issue.number}: ${issue.title}`,
        issue.body || '(no description)',
        comments ? `## Comments\n\n${comments}` : '',
    ].filter(Boolean).join('\n\n')
}

const commandList = (commands) => commands.map((command) => `- \`${command}\``).join('\n')

function checksSection({ checks, slowChecks }) {
    const beforeCommit = checks.length > 0
        ? `Before each commit, every one of these must pass:\n${commandList(checks)}`
        : 'Run the project\'s tests and linters before each commit; they must pass.'
    const afterwards = slowChecks.length > 0
        ? `\n\nThese take several minutes and the factory runs them once you are done, so don't run them whole. Run only the tests your change can affect, and update the ones it makes wrong:\n${commandList(slowChecks)}`
        : ''

    return beforeCommit + afterwards
}

const UNATTENDED_RULES = `# Rules
- Run the checks in the foreground and wait for them to finish. Never start them in the background to come back later.
- You are running unattended. Nobody will answer questions, and any tool call that would need approval is refused. Wherever a skill tells you to ask or confirm with the user, decide yourself and record the decision in your final message.
- You have no network access except the model API. Do not push, open PRs, or call GitHub. The ticket is given above: do not fetch it.
- Read CLAUDE.md / AGENTS.md first and follow the repository's conventions.
- Make small, focused commits in conventional commit format (\`type: description\`). Never mention AI or Claude in commit messages.`

const CONTAINER_RULES = `- \`php\` and \`composer\` run in a test container with no network, so \`php artisan test\` and \`vendor/bin/pint\` work as they are. Ignore instructions to use \`docker compose exec\` or \`make worktree-run\`: Docker can't be reached from here.
- Never run two test commands at the same time: they share files in the worktree and break each other.`

const codingRules = (inContainer) => (inContainer ? `${UNATTENDED_RULES}\n${CONTAINER_RULES}` : UNATTENDED_RULES)

/** The slash command must open the prompt: headless claude only expands a skill when the prompt starts with it. */
export function implementPrompt({ issue, base, checks, slowChecks, inContainer }) {
    return `/implement
${ticketSection(issue)}

# Factory overrides to the implement workflow
- TDD: pick the seams yourself (the ticket's public behaviour, at the highest seam that runs fast) and list them in your final message. Do not wait for confirmation.
- Skip the implement skill's own matt-code-review step: the factory runs it as a separate, cold review after you finish.
- After the work is committed, call the Skill tool with "no-comments" on the scope \`git diff origin/${base}...HEAD\`. No constraint encodings are pre-approved: report them open. Commit its changes separately (\`refactor: remove narration comments\` or similar), with the checks green.
- If the ticket is too ambiguous to implement safely, make no commits and explain what is unclear in your final message.

${checksSection({ checks, slowChecks })}

${codingRules(inContainer)}

End with a report for the human reviewer, not a PR description:
- **Decisions:** the rule or option you chose where the ticket left one open, and the TDD seams.
- **Evidence:** each new or changed test, and what it showed failing before the fix and passing after.
- **Checks:** which passed, which failed or could not run, and why.
- **Open:** anything left for a human (behaviour changes outside the ticket, constraints /no-comments reported open).`
}

export function proofPrompt({ issue, base, proof }) {
    return `Check in the real, running app that this branch does what ticket #${issue.number} asks. The automated tests already pass: your job is to see the change work, not to review the code.

${ticketSection(issue)}

# The app
- It runs this branch at ${proof.url}, reachable only through the two commands below. ${proof.notes ?? ''}
- \`php artisan …\` runs in the app, for example \`php artisan tinker --execute '…'\`. It has network, so a change to an external API can be tried for real.
- \`${APP_NODE} <file>\` runs a Node script next to the app. Write scripts as \`.mjs\` files in \`${PROOF_DIR}/\` and drive the pages with \`import { chromium } from 'playwright'\`. The browser is installed.
- No other command reaches the app.

# What to do
1. Read the change with \`git diff origin/${base}...HEAD\`, and pick the few behaviours of the ticket a user would notice.
2. Try each one. For a page, use a phone width (375) and a desktop width (1440), and save screenshots as PNG files in \`${PROOF_DIR}/\`. Create the data you need through the pages or tinker.
3. Look at each screenshot with Read before you rely on it. Look for browser console errors too.

# Rules
- You are running unattended. Do not ask anything, and do not edit files outside \`${PROOF_DIR}/\`.
- Run one command per Bash call, with no \`cd\`, pipe or \`;\`. Anything else is refused.
- \`verdict\`: "${PROOF_VERDICTS.proven}" only when you saw every behaviour you picked work. "${PROOF_VERDICTS.broken}" when you saw one fail because of the code. "${PROOF_VERDICTS.unproven}" when you couldn't try one, for example because an API key is missing.
- \`summary\`: a few short lines of markdown for the pull request: what you tried and what you saw. For "${PROOF_VERDICTS.unproven}", say what a human has to try.
- \`findings\`: for "${PROOF_VERDICTS.broken}", the steps, what happened and what was expected. Empty otherwise.
- \`screenshots\`: at most 6, the ones that show the change, each with its file name and a short caption.`
}

export function planPrompt({ issues }) {
    return `Work out which files each of these tickets will change in this repository, so tickets that touch the same files aren't run together. Do not solve them.

${issues.map(ticketSection).join('\n\n---\n\n')}

# Rules
- Search the code for each ticket. Tickets can name files that have moved: list the paths that exist now.
- \`files\`: paths from the repository root that the ticket will very likely change, existing test files included. For a new file, give the path it will probably have. Leave out files it only reads.
- \`dependsOn\`: numbers of other tickets that must be merged first for this one to be done correctly. Sharing a file isn't a dependency.
- Return every ticket exactly once.
- You are running unattended and must not edit any file. Do not ask anything.`
}

export function reviewPrompt({ issue, base }) {
    return `/matt-code-review origin/${base}

The fixed point is \`origin/${base}\`. The spec is ticket #${issue.number}, given in full below: do not fetch it from the tracker (there is no network).

${ticketSection(issue)}

# Factory rules
- You are running unattended and must not edit any file. Do not ask anything: the fixed point and the spec are above.
- Always spawn the Standards and Spec sub-agents in parallel, however small the diff: the separation is the point of this review.
- Spawn both in one message with \`run_in_background: false\`, and give the structured output only once both reports are back. A backgrounded sub-agent ends your turn before it reports, and the factory reads only your final output.
- Do not run tests or linters: the factory already ran its checks and they pass. The implementer works test-first, so tests in the diff are requested: judge them on the test standards only.
- Tell both sub-agents: run one git command per Bash call, with no \`cd\`, pipe or \`;\`, and use Read, Grep and Glob for files. Anything else is refused.
- \`axes\`: "${AXIS_STATUSES.complete}" only when that sub-agent read the whole diff and reported. If it was refused a tool it needed, or returned nothing, say "${AXIS_STATUSES.incomplete}".
- After aggregating the two axes, decide the verdict:
  - "${REVIEW_VERDICTS.fail}" if the Standards axis found a hard violation of a documented standard, or the Spec axis found a missing or partial requirement or a wrong implementation.
  - "${REVIEW_VERDICTS.pass}" otherwise. Baseline smells and scope creep alone are judgement calls: report them, but they do not fail the review.
- \`findings\`: only the findings that caused a fail, each naming the file and what to change. Empty on a pass.
- \`report\`: the aggregated review as markdown, with the \`## Standards\` and \`## Spec\` sections and the one-line summary, judgement calls included.`
}

export function reworkPrompt({ issue, findings, checks, slowChecks, inContainer }) {
    return `${ticketSection(issue)}

# Task
An automated review of this branch failed. Fix only these findings, nothing else. Where a fix changes behaviour, write the failing test first. Add no narration comments.
${findings.map((finding, index) => `${index + 1}. ${finding}`).join('\n')}

${checksSection({ checks, slowChecks })}

${codingRules(inContainer)}

End with one line per finding saying how you fixed it.`
}

export function prBodyPrompt({ issue, base, implementationReport, reviewReport, passedChecks }) {
    return `/pr
Write the PR body for branch HEAD against \`origin/${base}\`, which implements ticket #${issue.number}. See the change with \`git diff origin/${base}...HEAD\` and \`git log origin/${base}..HEAD\`.

${ticketSection(issue)}

# Implementer's report
Use it for the Evidence section (the tests that failed before and pass after) and for Merge Danger. Do not copy it verbatim.

${implementationReport}

# Checks
${passedChecks.length > 0 ? `The factory ran these after that report, and they all passed on the final code. Where the report says one wasn't run or failed, it is out of date:\n${commandList(passedChecks)}` : 'No check ran on the final code, or some failed.'}

# Automated review
${reviewReport}

# Factory rules
- You are running unattended and must not edit any file. Do not ask anything.
- Do not include a "Closes #" line or the review: the factory adds both.
- Once drafted, call the Skill tool with "unslop" on the body and apply its edits.
- \`body\`: the final PR body in markdown, nothing else.`
}
