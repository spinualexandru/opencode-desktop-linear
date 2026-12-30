import type { Issue, Label, Project, State, StateType, Team } from "./linear"

// Sorting, grouping and the board's columns. No host services, so `bun test` can run it.

export const SORT_FIELDS = [
  "activity",
  "status",
  "priority",
  "due",
  "updated",
  "created",
  "estimate",
  "assignee",
  "title",
] as const
export type SortField = (typeof SORT_FIELDS)[number]

export interface SortRule {
  readonly field: SortField
  /** Against the field's natural order, such as least active first. */
  readonly reverse: boolean
}

export const DEFAULT_SORT: readonly SortRule[] = [{ field: "activity", reverse: false }]

/** Under what the user picked: what is being worked on, then what matters, then what is recent. */
const TIE_BREAKERS: readonly SortField[] = ["activity", "status", "priority", "updated"]

/** The group of tasks without a project. */
export const NO_PROJECT = "none"

// What is under way comes first, and finished work last.
const LIST_ORDER: readonly StateType[] = [
  "started",
  "unstarted",
  "triage",
  "backlog",
  "completed",
  "canceled",
  "duplicate",
]
// A board reads from the start of the work to its end.
const BOARD_ORDER: readonly StateType[] = [
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
  "duplicate",
]

const DONE: readonly StateType[] = ["completed", "canceled", "duplicate"]
export const isDone = (state: State | undefined) => state !== undefined && DONE.includes(state.type)

/** How much a project is worked on: sessions in OpenCode first, then the user's own tasks in Linear, then any change. */
export type Activity = readonly [sessions: number, mine: number, latest: number]
const INACTIVE: Activity = [0, 0, 0]

export interface Lookup {
  readonly state: (id: string) => State | undefined
  readonly user: (id: string) => { readonly name: string } | undefined
}

type Key = number | string | null

const compareKeys = (a: Key, b: Key, reverse: boolean) => {
  if (a === b) return 0
  // What has no value stays last in both directions.
  if (a === null) return 1
  if (b === null) return -1
  const order = typeof a === "string" ? a.localeCompare(b as string) : a - (b as number)
  return reverse ? -order : order
}

const keysOf = (field: SortField, issue: Issue, lookup: Lookup, activity: ReadonlyMap<string, Activity>): Key[] => {
  switch (field) {
    case "activity":
      return (activity.get(issue.projectId ?? NO_PROJECT) ?? INACTIVE).map((value) => -value)
    case "status": {
      const state = lookup.state(issue.stateId)
      // Further along first, as Linear lists In Review above In Progress.
      return state ? [LIST_ORDER.indexOf(state.type), -state.position] : [null, null]
    }
    case "priority":
      return [issue.priority === 0 ? null : issue.priority]
    case "due":
      return [issue.dueDate]
    case "updated":
      return [-Date.parse(issue.updatedAt)]
    case "created":
      return [-Date.parse(issue.createdAt)]
    case "estimate":
      return [issue.estimate === null ? null : -issue.estimate]
    case "assignee":
      return [(issue.assigneeId && lookup.user(issue.assigneeId)?.name) || null]
    case "title":
      return [issue.title]
  }
}

export function sortIssues(
  issues: readonly Issue[],
  rules: readonly SortRule[],
  lookup: Lookup,
  activity: ReadonlyMap<string, Activity>,
): Issue[] {
  const chosen = rules.map((rule) => rule.field)
  const all = [
    ...rules,
    ...TIE_BREAKERS.filter((field) => !chosen.includes(field)).map((field) => ({ field, reverse: false })),
  ]
  return issues
    .map((issue) => ({ issue, keys: all.map((rule) => keysOf(rule.field, issue, lookup, activity)) }))
    .sort((a, b) => {
      for (let rule = 0; rule < all.length; rule++) {
        for (let part = 0; part < a.keys[rule]!.length; part++) {
          const order = compareKeys(a.keys[rule]![part]!, b.keys[rule]![part]!, all[rule]!.reverse)
          if (order !== 0) return order
        }
      }
      return a.issue.id < b.issue.id ? -1 : 1
    })
    .map(({ issue }) => issue)
}

export interface Group {
  /** A project's id, or `NO_PROJECT`. */
  readonly id: string
  readonly issues: readonly Issue[]
}

/**
 * Groups sorted tasks by project. A project goes where its first task is, after the pinned ones. Tasks without a
 * project come last.
 */
export function groupIssues(sorted: readonly Issue[], pinned: readonly string[]): Group[] {
  const groups = new Map<string, Issue[]>()
  for (const issue of sorted) {
    const id = issue.projectId ?? NO_PROJECT
    const group = groups.get(id)
    if (group) group.push(issue)
    else groups.set(id, [issue])
  }
  const rank = (id: string) => (pinned.includes(id) ? 0 : id === NO_PROJECT ? 2 : 1)
  return [...groups].map(([id, issues]) => ({ id, issues })).sort((a, b) => rank(a.id) - rank(b.id))
}

const DAY = 24 * 60 * 60 * 1000
const HALF_LIFE = 14 * DAY

/** 1 now, half of it two weeks ago, next to nothing after a few months. */
export const decay = (time: number, now: number) => Math.pow(0.5, Math.max(0, now - time) / HALF_LIFE)

export function projectActivity(
  issues: readonly Issue[],
  /** OpenCode project to Linear project. */
  links: Readonly<Record<string, string>>,
  /** OpenCode project to how much it was used. */
  sessions: Readonly<Record<string, number>>,
  viewerId: string,
  now: number,
): Map<string, Activity> {
  const result = new Map<string, [number, number, number]>()
  const of = (id: string) => {
    const entry = result.get(id) ?? [0, 0, 0]
    result.set(id, entry)
    return entry
  }
  for (const [openCodeProject, linearProject] of Object.entries(links))
    of(linearProject)[0] += sessions[openCodeProject] ?? 0
  for (const issue of issues) {
    const entry = of(issue.projectId ?? NO_PROJECT)
    const updated = Date.parse(issue.updatedAt)
    if (issue.assigneeId === viewerId) entry[1] += decay(updated, now)
    entry[2] = Math.max(entry[2], updated)
  }
  return result
}

/** Statuses of the same name and kind in several teams share a column. */
export interface Column {
  readonly key: string
  readonly name: string
  readonly type: StateType
  readonly color: string
}

export const columnKey = (state: State) => `${state.type}:${state.name.trim().toLowerCase()}`

export function boardColumns(states: readonly State[], issues: readonly Issue[]): Column[] {
  const used = new Set(issues.map((issue) => issue.stateId))
  const columns = new Map<string, Column & { position: number; isUsed: boolean }>()
  for (const state of states) {
    const key = columnKey(state)
    const column = columns.get(key)
    if (column) column.isUsed ||= used.has(state.id)
    else columns.set(key, { ...state, key, isUsed: used.has(state.id) })
  }
  // These take room on every board, and most boards have nothing in them.
  const isOptional = (type: StateType) => type === "triage" || type === "canceled" || type === "duplicate"
  return [...columns.values()]
    .filter((column) => column.isUsed || !isOptional(column.type))
    .sort((a, b) => BOARD_ORDER.indexOf(a.type) - BOARD_ORDER.indexOf(b.type) || a.position - b.position)
    .map(({ key, name, type, color }) => ({ key, name, type, color }))
}

/** The column a point is over, counting from the start of the first one. Beyond the ends it is the nearest. */
export const columnAt = (x: number, columnWidth: number, count: number) =>
  Math.min(count - 1, Math.max(0, Math.floor(x / columnWidth)))

/** The status a task of this team gets in a column. None when the team has nothing like it. */
export function stateForColumn(states: readonly State[], teamId: string, column: Column) {
  const own = states.filter((state) => state.teamId === teamId)
  return (
    own.find((state) => columnKey(state) === column.key) ??
    own.filter((state) => state.type === column.type).sort((a, b) => a.position - b.position)[0]
  )
}

/** A team's first status of a kind, which is the plain one: In Progress before In Review. */
export const firstState = (states: readonly State[], teamId: string, type: StateType) =>
  states.filter((state) => state.teamId === teamId && state.type === type).sort((a, b) => a.position - b.position)[0]

/** A label from a group takes the place of the group's other label, unless the group allows several. */
export function toggleLabel(current: readonly string[], id: string, labels: ReadonlyMap<string, Label>): string[] {
  if (current.includes(id)) return current.filter((other) => other !== id)
  const parent = labels.get(id)?.parentId ?? null
  const isExclusive = parent !== null && !labels.get(parent)?.isMulti
  return [...current.filter((other) => !isExclusive || labels.get(other)?.parentId !== parent), id]
}

/** The labels a team's tasks can have: the workspace's, its own and its parent teams'. */
export function teamLabels(labels: readonly Label[], teams: ReadonlyMap<string, Team>, teamId: string) {
  const line = new Set<string>()
  for (let id: string | null = teamId; id !== null && !line.has(id); id = teams.get(id)?.parentId ?? null) line.add(id)
  return labels.filter((label) => !label.isGroup && (label.teamId === null || line.has(label.teamId)))
}

/** Projects under each of their teams, as the settings list them. A finished project shows only while it is picked. */
export function projectsByTeam(projects: readonly Project[], teams: readonly Team[], picked?: string | null) {
  const open = projects
    .filter((project) => (project.status !== "completed" && project.status !== "canceled") || project.id === picked)
    .sort((a, b) => a.name.localeCompare(b.name))
  return [...teams]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((team) => ({ team, projects: open.filter((project) => project.teamIds.includes(team.id)) }))
    .filter((entry) => entry.projects.length > 0)
}

const SIZES = ["XS", "S", "M", "L", "XL", "XXL", "XXXL"]
const FIBONACCI = [1, 2, 3, 5, 8, 13, 21]
const SCALES: Record<string, readonly number[]> = {
  exponential: [1, 2, 4, 8, 16, 32, 64],
  fibonacci: FIBONACCI,
  linear: [1, 2, 3, 4, 5, 6, 7],
  tShirt: FIBONACCI,
}

export function estimateLabel(team: Team | undefined, value: number) {
  const size = team?.estimation === "tShirt" ? SIZES[FIBONACCI.indexOf(value)] : undefined
  return size ?? String(value)
}

/** What a team can estimate with. Empty when it does not use estimates. */
export function estimateValues(team: Team | undefined): number[] {
  const scale = team ? SCALES[team.estimation] : undefined
  if (!team || !scale) return []
  return [...(team.estimateZero ? [0] : []), ...scale.slice(0, team.estimateExtended ? 7 : 5)]
}

/** `YYYY-MM-DD` in local time. */
export function toDay(date: Date) {
  const two = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

/** A date typed as `YYYY-MM-DD`, or null when it is not one. */
export function parseDay(text: string): string | null {
  const match = text.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(year, month - 1, day)
  return date.getMonth() === month - 1 && date.getDate() === day ? toDay(date) : null
}

export function dueChoices(now: Date): { readonly id: string; readonly day: string }[] {
  const after = (days: number) => toDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days))
  const toFriday = (5 - now.getDay() + 7) % 7
  const choices = [
    { id: "today", day: after(0) },
    { id: "tomorrow", day: after(1) },
    { id: "friday", day: after(toFriday) },
    { id: "week", day: after(7) },
    { id: "twoWeeks", day: after(14) },
  ]
  // On a Friday, "this Friday" is today.
  return choices.filter((choice, index) => choices.findIndex((other) => other.day === choice.day) === index)
}
