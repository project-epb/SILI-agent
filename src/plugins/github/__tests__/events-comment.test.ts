import { describe, it, expect } from 'vitest'
import {
  renderCommitComment,
  renderIssueComment,
  renderPullRequestReviewComment,
} from '../events/comment'

const opts = { bodyMaxLength: 500 }
const repo = { full_name: 'org/repo' }

describe('renderIssueComment', () => {
  const base = {
    action: 'created',
    repository: repo,
    sender: { login: 'alice' },
    issue: { number: 5, pull_request: undefined },
    comment: { user: { login: 'alice', type: 'User' }, body: 'looks good' },
  }
  it('renders a created issue comment with body', () => {
    expect(renderIssueComment(base, opts)).toBe('alice commented on issue org/repo#5\nlooks good')
  })
  it('labels PR comments as pull request', () => {
    const pr = { ...base, issue: { number: 5, pull_request: {} } }
    expect(renderIssueComment(pr, opts)).toBe('alice commented on pull request org/repo#5\nlooks good')
  })
  it('edited action says "edited a comment"', () => {
    expect(renderIssueComment({ ...base, action: 'edited' }, opts))
      .toBe('alice edited a comment on issue org/repo#5\nlooks good')
  })
  it('deleted action produces a delete line and no body', () => {
    expect(renderIssueComment({ ...base, action: 'deleted' }, opts))
      .toBe('alice deleted a comment on issue org/repo#5')
  })
  it('names the editor, not the author, when someone else edits the comment', () => {
    expect(renderIssueComment({ ...base, action: 'edited', sender: { login: 'bob' } }, opts))
      .toBe('bob edited a comment by alice on issue org/repo#5\nlooks good')
  })
  it('names the deleter and the author when someone else deletes the comment', () => {
    expect(renderIssueComment({ ...base, action: 'deleted', sender: { login: 'bob' } }, opts))
      .toBe('bob deleted a comment by alice on issue org/repo#5')
  })
  // Bot filtering is sender-based and lives in the webhook layer.
  it('renders a bot-authored comment — filtering is not the renderer’s job', () => {
    const p = { ...base, comment: { user: { login: 'renovate[bot]', type: 'Bot' }, body: 'x' } }
    expect(renderIssueComment(p, opts)).toBe('renovate[bot] commented on issue org/repo#5\nx')
  })
})

describe('renderCommitComment', () => {
  it('renders commit id (6) + path + body', () => {
    const p = {
      action: 'created', repository: repo, sender: { login: 'alice' },
      comment: { user: { login: 'alice', type: 'User' }, body: 'nit', commit_id: 'abcdef1234', path: 'a/b.ts' },
    }
    expect(renderCommitComment(p, opts))
      .toBe('alice commented on commit org/repo@abcdef\nPath: a/b.ts\nnit')
  })
})

describe('renderPullRequestReviewComment', () => {
  it('renders review comment with pr number + path + body', () => {
    const p = {
      action: 'created', repository: repo, sender: { login: 'alice' },
      pull_request: { number: 9 },
      comment: { user: { login: 'alice', type: 'User' }, body: 'why?', path: 'a/b.ts' },
    }
    expect(renderPullRequestReviewComment(p, opts))
      .toBe('alice commented on pull request review org/repo#9\nPath: a/b.ts\nwhy?')
  })
})
