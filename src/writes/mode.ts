/**
 * The `writes` setting: `"pi-github": { "writes": "allow" | "confirm" | "off" }`
 * in Pi's global or project settings, the project's winning. Pi reads its
 * settings files at startup and on /reload, and /reload starts a new extension
 * instance, so the mode is read once per instance. No Effect import: the entry
 * reads it before the program loads.
 */

export const WRITE_MODES = ["allow", "confirm", "off"] as const

export type WritesMode = (typeof WRITE_MODES)[number]

export interface ModeReading {
  readonly mode: WritesMode
  /** Why the setting was not used as written, to show the user once. */
  readonly problem: string | undefined
}

const isMode = (value: unknown): value is WritesMode => WRITE_MODES.some((mode) => mode === value)

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null && !Array.isArray(value)

const invalid = (setting: string, value: unknown): ModeReading => ({
  mode: "confirm",
  problem: `${setting} is ${JSON.stringify(value)}, not "allow", "confirm" or "off"; every GitHub write asks first until it is fixed.`
})

/** The mode in Pi's merged settings; a value it does not know confirms every write. */
export const readMode = (settings: unknown): ModeReading => {
  const section = isRecord(settings) ? settings["pi-github"] : undefined
  if (section === undefined) return { mode: "allow", problem: undefined }
  if (!isRecord(section)) return invalid("pi-github", section)
  const value = section["writes"]
  if (value === undefined) return { mode: "allow", problem: undefined }
  return isMode(value) ? { mode: value, problem: undefined } : invalid("pi-github.writes", value)
}

/** What modeOf needs from Pi; tests pass a stand-in. */
export interface SettingsSource {
  readonly getSettings: () => unknown
}

const readings = new WeakMap<SettingsSource, ModeReading>()

/** The mode of the extension instance `pi` belongs to, read on first use. */
export const modeOf = (pi: SettingsSource): ModeReading => {
  const known = readings.get(pi)
  if (known !== undefined) return known
  const reading = readMode(pi.getSettings())
  readings.set(pi, reading)
  return reading
}

/** Why a write is refused with writes off, or confirmed with no UI; each caller adds what was not done. */
export const WRITES_OFF = "pi-github.writes is \"off\": this session only reads GitHub."
export const NO_UI = "pi-github.writes is \"confirm\", and this session has no UI to ask the user in."

export type Decision = "Allow" | "Ask" | { readonly kind: "Refuse"; readonly reason: string }

/** What a write gets under `mode`: run, ask the user first, or refused. `hasUI`: Pi can show a dialog. */
export const decide = (mode: WritesMode, hasUI: boolean): Decision => {
  if (mode === "allow") return "Allow"
  if (mode === "off") return { kind: "Refuse", reason: WRITES_OFF }
  return hasUI ? "Ask" : { kind: "Refuse", reason: NO_UI }
}
