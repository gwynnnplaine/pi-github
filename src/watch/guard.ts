/** Bash commands that wait on CI in the foreground, which github watch_checks replaces. */

const WAITS: ReadonlyArray<{ readonly pattern: RegExp; readonly name: string }> = [
  { pattern: /\bgh\s+pr\s+checks\b[^|;&\n]*\s--watch\b/, name: "gh pr checks --watch" },
  { pattern: /\bgh\s+run\s+watch\b/, name: "gh run watch" },
  { pattern: /\bgh\s+event\s+listen\b/, name: "gh event listen" }
]

/** Why `command` is blocked, or `undefined` when it does not wait on CI. */
export const blockedWait = (command: string): string | undefined => {
  const found = WAITS.find((wait) => wait.pattern.test(command))
  return found === undefined
    ? undefined
    : `${found.name} holds the turn until CI ends. Use github watch_checks instead: it watches in the background and messages you when no check is running, with the failed logs. github list_pr_checks shows the checks now. If the user asked for ${found.name} itself, ask them to run it.`
}
