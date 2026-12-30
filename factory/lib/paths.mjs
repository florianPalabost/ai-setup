import { matchesGlob } from 'node:path'

export const matchesAny = (path, patterns) => patterns.some((pattern) => matchesGlob(path, pattern))
