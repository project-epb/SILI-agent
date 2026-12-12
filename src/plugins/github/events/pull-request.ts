import type { EventRenderer } from '../types'
import { cleanBody, issueName } from './util'

export const renderPullRequest: EventRenderer = (payload, opts) => {
  const { repository, sender } = payload
  const pr = payload.pull_request
  const name = issueName(repository, pr)
  const lead = () => {
    const prefix = new RegExp(`^${repository.owner.login}:`)
    return `(${pr.base.label.replace(prefix, '')} ← ${pr.head.label.replace(prefix, '')})`
  }
  // A draft is work in progress: nothing about it is pushed until it is marked ready, and
  // that event then announces it in full, as `opened` does for a PR opened ready.
  switch (payload.action) {
    case 'opened':
      if (pr.draft) return null
      return [
        `${sender.login} opened a pull request ${name} ${lead()}`,
        `Title: ${pr.title}`,
        cleanBody(pr.body, opts.bodyMaxLength),
      ].join('\n')
    case 'ready_for_review':
      return [
        `${sender.login} marked ${name} as ready for review ${lead()}`,
        `Title: ${pr.title}`,
        cleanBody(pr.body, opts.bodyMaxLength),
      ].join('\n')
    case 'closed':
      return `${sender.login} ${pr.merged ? 'merged' : 'closed'} pull request ${name}\n${pr.title}`
    case 'reopened':
      return `${sender.login} reopened pull request ${name}\n${pr.title}`
    case 'review_requested':
      if (pr.draft) return null
      return 'requested_reviewer' in payload
        ? `${sender.login} requested a review from ${payload.requested_reviewer.login} on ${name}`
        : `${sender.login} requested a review from team ${payload.requested_team.name} on ${name}`
    case 'converted_to_draft':
      return null
    default:
      return null
  }
}

export const renderPullRequestReview: EventRenderer = (payload, opts) => {
  if (payload.action !== 'submitted') return null
  const { review, repository, pull_request } = payload
  if (!review.body) return null
  const name = issueName(repository, pull_request)
  return [
    `${review.user.login} reviewed pull request ${name}`,
    cleanBody(review.body, opts.bodyMaxLength),
  ].join('\n')
}
