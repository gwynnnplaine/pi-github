const escape = (char: string): string => (/[\\^$+?.()|{}[\]]/.test(char) ? `\\${char}` : char)

/**
 * A glob as a whole-path regular expression: `*` and `?` stay within one path
 * segment, `**` crosses them (`**\/` also matches no directory), `{a,b}` is a choice.
 */
export const globToRegExp = (pattern: string): RegExp => {
  let out = ""
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i] ?? ""
    if (pattern.startsWith("**/", i)) {
      out += "(?:.*/)?"
      i += 2
    } else if (pattern.startsWith("**", i)) {
      out += ".*"
      i += 1
    } else if (ch === "*") {
      out += "[^/]*"
    } else if (ch === "?") {
      out += "[^/]"
    } else if (ch === "{" && pattern.indexOf("}", i) > i) {
      const end = pattern.indexOf("}", i)
      const choices = pattern.slice(i + 1, end).split(",").map((part) => part.trim().replaceAll(/[\\^$*+?.()|{}[\]]/g, "\\$&"))
      out += `(?:${choices.join("|")})`
      i = end
    } else {
      out += escape(ch)
    }
  }
  return new RegExp(`^${out}$`)
}
