/**
 * Bash commands that change GitHub through gh. It is pattern matching: it
 * catches the commands an agent usually writes, not a deliberate bypass.
 */

/** Where a command starts in a segment: after a `(` or `{`, variable assignments and wrappers such as sudo. */
const START = String.raw`^\s*[({]?\s*(?:\w+=\S*\s+)*(?:(?:sudo|env|command|time|exec|nohup)\s+)*`

/** `gh <rest>` at the start of a command, captured as the command's name. */
const gh = (rest: string): RegExp => new RegExp(`${START}(gh\\s+${rest})`)

const COMMANDS: ReadonlyArray<RegExp> = [
  gh(String.raw`pr\s+(?:create|merge|comment|review|close|reopen|edit|ready)\b`),
  gh(String.raw`issue\s+(?:create|comment|close|reopen|edit|delete)\b`),
  gh(String.raw`release\s+(?:create|edit|delete|delete-asset|upload)\b`),
  gh(String.raw`repo\s+(?:create|delete|edit|rename|archive)\b`),
  gh(String.raw`run\s+(?:rerun|cancel)\b`),
  gh(String.raw`workflow\s+run\b`)
]

const API = gh(String.raw`api\b`)
const GRAPHQL = gh(String.raw`api\s+graphql\b`)
const MUTATION = /\bmutation\b/
/** `-X POST`, `-XPOST`, `--method POST`, `--method=POST`. */
const METHOD = /(?:^|\s)(?:-X\s*|--method[=\s]\s*)["']?([A-Za-z]+)/
/** Fields and input make gh api send a POST unless a method is given. */
const BODY = /(?:^|\s)(?:-[fF]|--field|--raw-field|--input)/
const READ_METHODS = ["GET", "HEAD"]

/** A request for gh's help, which prints and exits. */
const HELP = /\s(?:--help|-h)(?:\s|$)/

/** The gh api write in `segment`, such as `gh api POST`, or `undefined` for a read. */
const apiWrite = (segment: string, command: string): string | undefined => {
  if (GRAPHQL.test(segment)) return MUTATION.test(command) ? "gh api graphql mutation" : undefined
  const method = METHOD.exec(segment)?.[1]?.toUpperCase()
  if (method !== undefined) return READ_METHODS.includes(method) ? undefined : `gh api ${method}`
  return BODY.test(segment) ? "gh api POST" : undefined
}

const writeIn = (segment: string, command: string): string | undefined => {
  if (HELP.test(segment)) return undefined
  if (API.test(segment)) return apiWrite(segment, command)
  const found = COMMANDS.map((pattern) => pattern.exec(segment)?.[1]).find((match) => match !== undefined)
  return found?.replace(/\s+/g, " ")
}

/** The first gh command in `command` that changes GitHub, such as `gh pr comment`, or `undefined`. */
export const ghWrite = (command: string): string | undefined => {
  for (const segment of command.split(/[|;&\n]/)) {
    const found = writeIn(segment, command)
    if (found !== undefined) return found
  }
  return undefined
}
