import type { Issue } from "./linear"

// OpenCode's models as its own selector lists them: Favorites, Recent, then every model by account. No host services,
// so `bun test` can run it. The rules follow the app's (`opencode-pickers/src/presets`).

export interface Model {
  /** `provider:model`. */
  readonly key: string
  readonly providerId: string
  readonly id: string
  readonly name: string
  /** The provider's name, and the account its models are listed under. */
  readonly provider: string
  readonly account: string
  readonly maker: string | null
  readonly free: boolean
  /** What it costs now as a share of its regular price, while it is on offer. */
  readonly factor: number | null
  readonly efforts: readonly string[]
  /** The effort it runs with when none is chosen. */
  readonly effort: string | null
  /** Older than the ones the app lists. A search still finds it. */
  readonly hidden: boolean
}

export interface RawModel {
  readonly id: string
  readonly providerID: string
  readonly type?: string
  readonly family?: string
  readonly name: string
  readonly enabled: boolean
  readonly variants: readonly { readonly id: string }[]
  readonly cost: readonly { readonly input: number }[]
  readonly time: { readonly released: number }
  readonly experimental?: {
    readonly promotion?: { readonly factor: number }
    readonly defaultVariant?: string
  }
}

export interface RawProvider {
  readonly id: string
  readonly name: string
  readonly integrationID?: string
}

/** A model that was used, and the effort it had. */
export interface Used {
  readonly key: string
  readonly effort: string | null
}

export interface ModelChoice {
  readonly model: Model
  readonly effort: string | null
}

export interface ModelRow extends ModelChoice {
  /** A favorite is also in its account's list, so a model's key does not tell its rows apart. */
  readonly id: string
  /** Outside its account's list a row says whose model it is. */
  readonly showsProvider: boolean
}

export type Heading = "favorites" | "recent" | "free" | "console" | "provider"

export interface ModelSection {
  readonly heading: Heading
  /** The provider's name, when that is the heading. */
  readonly title: string
  readonly rows: readonly ModelRow[]
}

const EFFORTS = ["off", "none", "thinking", "minimal", "low", "medium", "high", "xhigh", "max"]
const POPULAR = [
  "opencode-go",
  "opencode",
  "google-ai-plan",
  "openai",
  "anthropic",
  "claude-agent",
  "github-copilot",
  "google",
  "openrouter",
  "vercel",
]
const SIX_MONTHS = 6 * 30.436875 * 24 * 3600 * 1000
const RECENT_ROWS = 3
const REMEMBERED = 30
const SPEED = /[-:](ultra-?fast|ultra-?speed|high-?speed|fast|priority|flex|standby)$/

/** Who makes a model, by the start of its family or id. Each has an icon, `maker-<id>.svg`. */
const MAKERS: readonly (readonly [RegExp, string])[] = [
  [/^claude/, "anthropic"],
  [/^(gpt|codex|chatgpt|o[134](?![a-z0-9_]))/, "openai"],
  [/^(gemini|gemma)/, "google"],
  [/^grok/, "xai"],
  [/^deepseek/, "deepseek"],
  [/^(kimi|moonshot)/, "moonshotai"],
  [/^glm/, "zhipuai"],
  [/^(qwen|qwq)/, "alibaba"],
  [/^(mistral|codestral|devstral|magistral|ministral|pixtral)/, "mistral"],
  [/^(llama|muse)/, "meta"],
  [/^mimo/, "xiaomi"],
  [/^nemotron/, "nvidia"],
  [/^inkling/, "thinkingmachines"],
  [/^beam/, "reflection"],
  [/^step[-_ .]?\d/, "stepfun"],
  [/^minimax/, "minimax"],
  [/^nova/, "nova"],
  [/^command/, "cohere"],
  [/^sonar/, "perplexity"],
]
/** Providers with an icon, for the models of makers without one. */
const PROVIDER_ICONS: Readonly<Record<string, string>> = {
  "claude-agent": "anthropic",
  "opencode-go": "opencode",
  opencode: "opencode",
  openrouter: "openrouter",
  "github-copilot": "github-copilot",
  vercel: "vercel",
  "amazon-bedrock": "amazon-bedrock",
}

export const modelKey = (providerId: string, id: string) => `${providerId}:${id}`

export function makerOf(id: string, family?: string): string | null {
  for (const name of [family, id.split("/").pop()]) {
    const maker = name && MAKERS.find(([pattern]) => pattern.test(name.toLowerCase()))?.[1]
    if (maker) return maker
  }
  return null
}

/** `xhigh` as "XHigh", `high-reasoning` as "High Reasoning". */
export const effortLabel = (effort: string) =>
  effort === "xhigh"
    ? "XHigh"
    : effort
        .split(/[-_]/)
        .filter(Boolean)
        .map((word) => word[0]!.toUpperCase() + word.slice(1))
        .join(" ")

/** Every effort once, lowest first, and those of other names after them. */
export function effortScale(efforts: Iterable<string>): string[] {
  const names = new Set(efforts)
  names.delete("default")
  return [
    ...EFFORTS.filter((effort) => names.has(effort)),
    ...[...names].filter((effort) => !EFFORTS.includes(effort)).sort(),
  ]
}

const rankOf = (providerId: string) => {
  const rank = POPULAR.indexOf(providerId)
  return rank < 0 ? POPULAR.length : rank
}

// A free model says so beside its name.
const nameOf = (name: string, isFree: boolean) =>
  (isFree && name.replace(/( Free|-Free|\s*\(Free\))\s*$/i, "").trim()) || name

export function readModels(raw: readonly RawModel[], providers: readonly RawProvider[], now: number): Model[] {
  const byId = new Map(providers.map((provider) => [provider.id, provider]))
  const chat = raw.filter((model) => model.enabled && (model.type ?? "chat") === "chat")

  // The app lists the newest model of each family, if it is of the last six months.
  const shown = new Set<RawModel>()
  const newest = new Map<string, RawModel>()
  const isFree = (model: RawModel) => model.providerID === "opencode" && model.cost[0]?.input === 0
  for (const model of chat) {
    const { released } = model.time
    if (!released || isFree(model)) shown.add(model)
    if (!released || Math.abs(now - released) >= SIX_MONTHS) continue
    const family = [model.providerID, model.family, isFree(model), model.id.match(SPEED)?.[1]].join("|")
    const other = newest.get(family)
    if (!other || released > other.time.released) newest.set(family, model)
  }
  for (const model of newest.values()) shown.add(model)

  return chat
    .map((model): Model => {
      const free = isFree(model)
      const provider = byId.get(model.providerID)
      const isConsole = provider?.integrationID === "opencode"
      const name = provider?.name || model.providerID
      const efforts = effortScale(model.variants.map((variant) => variant.id))
      const preset = model.experimental?.defaultVariant
      const factor = model.experimental?.promotion?.factor
      return {
        key: modelKey(model.providerID, model.id),
        providerId: model.providerID,
        id: model.id,
        name: nameOf(model.name, free || factor === 0),
        // The Console names its providers "Workspace / Provider".
        provider: isConsole ? name.split(" / ").pop()! : name,
        account: free ? "free" : isConsole && model.providerID !== "opencode-go" ? "console" : model.providerID,
        maker: makerOf(model.id, model.family) ?? PROVIDER_ICONS[model.providerID] ?? null,
        free: free || factor === 0,
        factor: factor !== undefined && factor < 1 ? factor : null,
        efforts,
        effort: preset && efforts.includes(preset) ? preset : efforts.includes("medium") ? "medium" : null,
        hidden: !shown.has(model),
      }
    })
    .sort(
      (a, b) =>
        Number(a.account === "free") - Number(b.account === "free") ||
        rankOf(a.providerId) - rankOf(b.providerId) ||
        a.provider.localeCompare(b.provider) ||
        a.name.localeCompare(b.name, undefined, { numeric: true }),
    )
}

/** The effort a model starts with: the one asked for, the one it had last, or its own. */
export function effortOf(model: Model, asked: string | null, used: readonly Used[]) {
  if (asked && model.efforts.includes(asked)) return asked
  const last = used.find((entry) => entry.key === model.key)?.effort
  return last && model.efforts.includes(last) ? last : model.effort
}

export interface ListOptions {
  readonly favorites: readonly string[]
  /** Newest first. */
  readonly used: readonly Used[]
  readonly search: string
  /** An effort picked for whichever model comes next. Models without it keep their own. */
  readonly asked: string | null
}

export function listModels(models: readonly Model[], options: ListOptions): ModelSection[] {
  const { favorites, used, asked } = options
  const words = options.search.toLowerCase().split(/\s+/).filter(Boolean)
  const row = (model: Model, list: string): ModelRow => ({
    id: `${list}:${model.key}`,
    model,
    effort: effortOf(model, asked, used),
    showsProvider: list !== "all",
  })

  const sections: ModelSection[] = []
  if (words.length === 0) {
    const find = (key: string) => models.filter((model) => model.key === key)
    const starred = favorites.flatMap(find)
    const recent = used
      .filter((entry) => !favorites.includes(entry.key))
      .flatMap((entry) => find(entry.key))
      .slice(0, RECENT_ROWS)
    if (starred.length > 0)
      sections.push({ heading: "favorites", title: "", rows: starred.map((model) => row(model, "favorite")) })
    if (recent.length > 0)
      sections.push({ heading: "recent", title: "", rows: recent.map((model) => row(model, "recent")) })
  }

  const matches = (model: Model) => {
    if (words.length === 0) return !model.hidden
    const text = `${model.name} ${model.id} ${model.provider}${model.free ? " free" : ""}`.toLowerCase()
    return words.every((word) => text.includes(word))
  }
  const accounts = new Map<string, ModelRow[]>()
  for (const model of models) {
    if (!matches(model)) continue
    const rows = accounts.get(model.account)
    if (rows) rows.push(row(model, "all"))
    else accounts.set(model.account, [row(model, "all")])
  }
  for (const [account, rows] of accounts)
    sections.push({
      heading: account === "free" || account === "console" ? account : "provider",
      title: rows[0]!.model.provider,
      rows,
    })
  return sections
}

/** Puts a model at the front of those used. */
export const withUsed = (used: readonly Used[], key: string, effort: string | null): Used[] =>
  [{ key, effort }, ...used.filter((entry) => entry.key !== key)].slice(0, REMEMBERED)

export interface TaskContext {
  readonly project: string | null
  readonly priority: string | null
  readonly labels: readonly string[]
  readonly dueDate: string | null
}

/** What a model is told about a task. */
export function taskPrompt(issue: Pick<Issue, "identifier" | "title" | "url">, description: string, context: TaskContext) {
  const facts = [
    context.project && `Project: ${context.project}`,
    context.priority && `Priority: ${context.priority}`,
    context.labels.length > 0 && `Labels: ${context.labels.join(", ")}`,
    context.dueDate && `Due: ${context.dueDate}`,
  ].filter(Boolean)
  return [
    `Work on this Linear task: ${issue.identifier} ${issue.title}`,
    [issue.url, ...facts].join("\n"),
    description.trim(),
  ]
    .filter(Boolean)
    .join("\n\n")
}
