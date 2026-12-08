import { describe, it, expect } from 'vitest'
import { renderPush } from '../events/push'
import type { RenderOptions } from '../types'

const opts: RenderOptions = { bodyMaxLength: 500 }

const base = {
  pusher: { name: 'alice' },
  sender: { type: 'User' },
  repository: { full_name: 'org/repo' },
  ref: 'refs/heads/main',
  before: 'a'.repeat(40),
  after: 'b'.repeat(40),
  commits: [{ id: 'abcdef1234', message: 'fix: the thing\n\nlong body' }],
}

describe('renderPush', () => {
  it('renders pusher, branch, and first line of each commit', () => {
    expect(renderPush(base, opts)).toBe('alice pushed to org/repo:main\n[abcdef] fix: the thing')
  })
  // Bot filtering lives in the webhook layer (sender-based, config-driven), not here.
  it('renders a bot push — filtering is not the renderer’s job', () => {
    const p = { ...base, sender: { type: 'Bot' }, pusher: { name: 'renovate[bot]' } }
    expect(renderPush(p, opts)).toBe('renovate[bot] pushed to org/repo:main\n[abcdef] fix: the thing')
  })
  it('skips branch creation (before all zeros)', () => {
    expect(renderPush({ ...base, before: '0'.repeat(40) }, opts)).toBeNull()
  })
  it('skips branch deletion (after all zeros)', () => {
    expect(renderPush({ ...base, after: '0'.repeat(40) }, opts)).toBeNull()
  })

  describe('commit limit', () => {
    const commits = Array.from({ length: 8 }, (_, i) => ({ id: `${i}`.repeat(10), message: `c${i}` }))
    const many = { ...base, commits, compare: 'https://github.com/org/repo/compare/a...b' }

    it('collapses commits beyond pushMaxCommits into a count and the compare URL', () => {
      expect(renderPush(many, { ...opts, pushMaxCommits: 2 })).toBe(
        'alice pushed to org/repo:main\n[000000] c0\n[111111] c1\n… and 6 more commits\n' +
          'https://github.com/org/repo/compare/a...b'
      )
    })
    it('defaults to 5 when pushMaxCommits is omitted', () => {
      const lines = (renderPush(many, opts) as string).split('\n')
      expect(lines).toHaveLength(1 + 5 + 2)
      expect(lines[6]).toBe('… and 3 more commits')
    })
    it('lists every commit when pushMaxCommits is 0', () => {
      expect((renderPush(many, { ...opts, pushMaxCommits: 0 }) as string).split('\n')).toHaveLength(9)
    })
    it('adds nothing when the push fits', () => {
      expect(renderPush({ ...many, commits: commits.slice(0, 5) }, opts)).not.toContain('more commit')
    })
  })
})
