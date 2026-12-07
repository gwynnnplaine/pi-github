import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { Git, NoRepo, parseRemote, Repos } from "../src/github/repo.ts"

describe("parseRemote", () => {
  const cases: ReadonlyArray<readonly [string, string | undefined]> = [
    ["https://github.com/gwynnnplaine/pi-github.git", "gwynnnplaine/pi-github"],
    ["https://github.com/gwynnnplaine/pi-github", "gwynnnplaine/pi-github"],
    ["https://github.com/gwynnnplaine/pi-github/", "gwynnnplaine/pi-github"],
    ["git@github.com:gwynnnplaine/pi.github.git\n", "gwynnnplaine/pi.github"],
    ["ssh://git@github.com/o/r.git", "o/r"],
    ["https://gitlab.com/o/r.git", undefined],
    ["", undefined]
  ]
  for (const [url, expected] of cases) {
    it(`${JSON.stringify(url)} → ${expected ?? "none"}`, () => {
      const repo = parseRemote(url)
      assert.strictEqual(repo === undefined ? undefined : `${repo.owner}/${repo.name}`, expected)
    })
  }

  const Name = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,38}$/))
  it.prop("reads back every GitHub URL form", [Name, Name], ([owner, name]) => {
    const bare = name.replace(/\.git$/i, "") || "r"
    for (const url of [`https://github.com/${owner}/${bare}.git`, `git@github.com:${owner}/${bare}.git`, `ssh://git@github.com/${owner}/${bare}`]) {
      assert.deepStrictEqual(parseRemote(url), { owner, name: bare })
    }
  })
})

const reposWith = (origin: Effect.Effect<string, NoRepo>, calls: Array<string>) =>
  Effect.flatMap(Repos, (repos) => repos.resolve(undefined, "/work")).pipe(
    Effect.provide(Repos.layer.pipe(Layer.provide(Layer.succeed(Git, Git.of({ originUrl: (cwd) => (calls.push(cwd), origin), currentBranch: () => Effect.succeed("main") })))))
  )

describe("Repos", () => {
  it.effect("uses origin, not the fork's upstream", () =>
    Effect.gen(function*() {
      const repo = yield* reposWith(Effect.succeed("https://github.com/gwynnnplaine/pi-github.git\n"), [])
      assert.deepStrictEqual(repo, { owner: "gwynnnplaine", name: "pi-github" })
    }))

  it.effect("names an origin that is not on GitHub", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(reposWith(Effect.succeed("https://gitlab.com/o/r.git"), []))
      assert.isTrue(Exit.isFailure(exit))
      assert.include(String(Exit.isFailure(exit) ? exit.cause : ""), "gitlab.com/o/r.git")
    }))
})
