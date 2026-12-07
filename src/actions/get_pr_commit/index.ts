/** get_pr_commit: one commit of a PR, its message and each file's diff, a page of files at a time. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { fetchCommit, fetchCommits } from "../../github/pull.ts"
import { slug } from "../../github/repo.ts"
import { clip, renderPage } from "../../paging.ts"
import { day, defineAction, keyOf, NotFound, parsePull, perPageOf, pullNumberOf, reply, startOf } from "../action.ts"

/** One file's diff is cut here, so one huge file cannot fill the page. */
const MAX_PATCH_BYTES = 24 * 1024

/** Files per page when perPage is not given: diffs are long. */
const DEFAULT_FILES = 10

interface CommitRequest {
  readonly id: number | undefined
  readonly sha: string
  readonly perPage: number
}

export default defineAction<CommitRequest>({
  parse: (params) => {
    const target = parsePull(params)
    if (Result.isFailure(target)) return Result.fail(target.failure)
    if (params.commitSha === undefined) return Result.fail("commitSha is required: a SHA or prefix from list_pr_commits.")
    return Result.succeed({ ...target.success, sha: params.commitSha.trim().toLowerCase(), perPage: params.perPage === undefined ? DEFAULT_FILES : perPageOf(params) })
  },
  run: Effect.fn("github.get_pr_commit")(function*(request, call) {
    const number = yield* pullNumberOf(call, request.id)
    const commits = yield* fetchCommits(call.action, call.repo, number)
    const found = commits.filter((c) => c.sha.startsWith(request.sha))
    const [only] = found
    if (only === undefined || found.length > 1) {
      return yield* new NotFound({
        action: call.action,
        what: found.length > 1 ? `one commit for "${request.sha}" (it starts ${found.length} commits)` : `commit ${request.sha} in ${slug(call.repo)}#${number}`,
        hint: found.length > 1 ? "Pass more of the SHA." : "list_pr_commits shows the PR's commits."
      })
    }
    const commit = yield* fetchCommit(call.action, call.repo, only.sha)
    const key = keyOf(call, `#${number}`, commit.sha)
    const position = yield* startOf(call, key)
    const out = renderPage({
      key,
      perPage: request.perPage,
      position,
      source: { kind: "Offset" },
      total: commit.changes.length,
      items: commit.changes.slice(position.shown, position.shown + request.perPage),
      header: (range) => [
        `# Commit ${commit.sha.slice(0, 7)} in ${slug(call.repo)}#${number} · @${commit.author} · ${day(commit.date)}`,
        commit.url,
        "",
        ...(position.shown === 0 ? [commit.message, ""] : []),
        `Files ${range}`
      ],
      line: (c) => {
        const head = `## ${c.filename} (${c.status}, +${c.additions} −${c.deletions})`
        return c.patch === undefined ? `${head}\n_No diff from GitHub (binary or too large)._\n` : `${head}\n\`\`\`diff\n${clip(c.patch, MAX_PATCH_BYTES, "diff")}\n\`\`\`\n`
      },
      empty: `Commit ${commit.sha.slice(0, 7)} changes no files.\n\n${commit.message}`
    })
    return reply(out.text, { repo: slug(call.repo), number: number, sha: commit.sha, total: out.total, shown: out.shown, cursor: out.cursor })
  })
})
