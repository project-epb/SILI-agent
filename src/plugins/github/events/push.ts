import type { EventRenderer } from '../types'

/**
 * Returns null to skip branch create/delete (before/after all-zero SHAs) — those arrive
 * as their own `create`/`delete` events. Commit body is trimmed to its first line
 * (subject) — commit messages are plain text.
 *
 * Lists at most `pushMaxCommits` commits (0 = no limit): merging a PR can push dozens at
 * once and GitHub sends up to 2048 per delivery. The rest collapse into a count line plus
 * the compare URL.
 *
 * Bot filtering is NOT done here: it is sender-based and config-driven in webhook.ts.
 */
export const renderPush: EventRenderer = (payload, opts) => {
  const { pusher, commits, repository, ref, before, after, compare } = payload
  if (/^0+$/.test(before) || /^0+$/.test(after)) return null
  const branch = ref.replace(/^refs\/heads\//, '')
  const max = opts?.pushMaxCommits ?? 5
  const shown = max > 0 ? commits.slice(0, max) : commits
  const hidden = commits.length - shown.length
  return [
    `${pusher.name} pushed to ${repository.full_name}:${branch}`,
    ...shown.map((c: any) => `[${c.id.slice(0, 6)}] ${c.message.split('\n')[0]}`),
    ...(hidden > 0 ? [`… and ${hidden} more commit${hidden > 1 ? 's' : ''}`] : []),
    ...(hidden > 0 && compare ? [compare] : []),
  ].join('\n')
}
