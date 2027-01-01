import { describe, expect, test } from "bun:test"
import type { Issue, Label, State, Team } from "../gui/linear"
import {
  boardColumns,
  columnAt,
  dueChoices,
  estimateLabel,
  estimateValues,
  firstState,
  groupIssues,
  NO_PROJECT,
  parseDay,
  projectActivity,
  projectsByTeam,
  sortIssues,
  stateForColumn,
  teamLabels,
  toggleLabel,
} from "../gui/tasks"

const NOW = Date.parse("2026-06-15T12:00:00.000Z")
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString()

const state = (id: string, type: State["type"], position: number, teamId = "a", name = id): State => ({
  id,
  name,
  type,
  color: "#000000",
  position,
  teamId,
})
const STATES = [
  state("backlog", "backlog", 0),
  state("todo", "unstarted", 1),
  state("doing", "started", 2),
  state("review", "started", 3),
  state("done", "completed", 4),
]
const lookup = {
  state: (id: string) => STATES.find((item) => item.id === id),
  user: (id: string) => ({ name: id }),
}

const issue = (id: string, fields: Partial<Issue> = {}): Issue => ({
  id,
  identifier: id,
  title: id,
  url: "",
  priority: 0,
  estimate: null,
  dueDate: null,
  createdAt: daysAgo(1),
  updatedAt: daysAgo(1),
  stateId: "todo",
  teamId: "a",
  projectId: null,
  projectMilestoneId: null,
  assigneeId: null,
  labelIds: [],
  ...fields,
})
const ids = (issues: readonly Issue[]) => issues.map((item) => item.id).join(" ")
const none = new Map()

describe("sorting", () => {
  test("puts the most active project first, whatever its tasks", () => {
    const issues = [issue("quiet", { projectId: "p1", priority: 1 }), issue("busy", { projectId: "p2" })]
    const activity = projectActivity(issues, { "local/x": "p2" }, { "local/x": 3 }, "me", NOW)
    expect(ids(sortIssues(issues, [{ field: "activity", reverse: false }], lookup, activity))).toBe("busy quiet")
    expect(ids(sortIssues(issues, [{ field: "activity", reverse: true }], lookup, activity))).toBe("quiet busy")
  })

  test("falls back to the user's own recent tasks when nothing is linked", () => {
    const issues = [
      issue("other", { projectId: "p1", updatedAt: daysAgo(0) }),
      issue("mine", { projectId: "p2", assigneeId: "me", updatedAt: daysAgo(3) }),
    ]
    const activity = projectActivity(issues, {}, {}, "me", NOW)
    expect(ids(sortIssues(issues, [{ field: "activity", reverse: false }], lookup, activity))).toBe("mine other")
  })

  test("sorts by several fields in order", () => {
    const issues = [
      issue("a", { stateId: "todo", priority: 1 }),
      issue("b", { stateId: "doing", priority: 4 }),
      issue("c", { stateId: "doing", priority: 2 }),
      issue("d", { stateId: "review", priority: 0 }),
      issue("e", { stateId: "done", priority: 1 }),
    ]
    const rules = [
      { field: "status", reverse: false },
      { field: "priority", reverse: false },
    ] as const
    expect(ids(sortIssues(issues, rules, lookup, none))).toBe("d c b a e")
  })

  test("keeps tasks without a value last in both directions", () => {
    const issues = [
      issue("none"),
      issue("late", { dueDate: "2026-07-01" }),
      issue("soon", { dueDate: "2026-06-16" }),
    ]
    expect(ids(sortIssues(issues, [{ field: "due", reverse: false }], lookup, none))).toBe("soon late none")
    expect(ids(sortIssues(issues, [{ field: "due", reverse: true }], lookup, none))).toBe("late soon none")
  })
})

test("groups follow their first task, with pinned projects first", () => {
  const sorted = [issue("1", { projectId: "x" }), issue("2"), issue("3", { projectId: "y" }), issue("4", { projectId: "x" })]
  expect(groupIssues(sorted, []).map((group) => group.id)).toEqual(["x", "y", NO_PROJECT])
  expect(groupIssues(sorted, ["y"]).map((group) => group.id)).toEqual(["y", "x", NO_PROJECT])
  expect(groupIssues(sorted, [NO_PROJECT]).map((group) => group.id)).toEqual([NO_PROJECT, "x", "y"])
  expect(ids(groupIssues(sorted, [])[0]!.issues)).toBe("1 4")
})

describe("board", () => {
  const states = [
    ...STATES,
    state("b-todo", "unstarted", 0, "b", "Todo"),
    state("b-doing", "started", 1, "b", "Building"),
    state("canceled", "canceled", 9),
  ]

  test("teams share columns of the same name, and empty optional ones are left out", () => {
    const names = (issues: Issue[]) => boardColumns(states, issues).map((column) => column.name)
    expect(names([])).toEqual(["backlog", "todo", "Building", "doing", "review", "done"])
    expect(names([issue("1", { stateId: "canceled" })])).toContain("canceled")
  })

  test("a dropped task gets its own team's status", () => {
    const columns = boardColumns(states, [])
    const column = (name: string) => columns.find((item) => item.name === name)!
    expect(stateForColumn(states, "b", column("todo"))?.id).toBe("b-todo")
    expect(stateForColumn(states, "b", column("review"))?.id).toBe("b-doing")
    expect(stateForColumn(states, "b", column("done"))).toBeUndefined()
  })

  test("finds the column under the pointer", () => {
    expect([-50, 0, 239, 240, 5000].map((x) => columnAt(x, 240, 4))).toEqual([0, 0, 0, 1, 3])
  })
})

describe("labels", () => {
  const label = (id: string, fields: Partial<Label> = {}): Label => ({
    id,
    name: id,
    color: "#000000",
    teamId: null,
    parentId: null,
    isGroup: false,
    isMulti: false,
    ...fields,
  })
  const labels = [
    label("area", { isGroup: true }),
    label("front", { parentId: "area" }),
    label("back", { parentId: "area" }),
    label("tags", { isGroup: true, isMulti: true }),
    label("t1", { parentId: "tags" }),
    label("t2", { parentId: "tags" }),
    label("bug"),
    label("own", { teamId: "child" }),
    label("inherited", { teamId: "parent" }),
    label("foreign", { teamId: "other" }),
  ]
  const byId = new Map(labels.map((item) => [item.id, item]))

  test("a group keeps one label unless it allows several", () => {
    expect(toggleLabel(["bug", "front"], "back", byId)).toEqual(["bug", "back"])
    expect(toggleLabel(["t1"], "t2", byId)).toEqual(["t1", "t2"])
    expect(toggleLabel(["bug", "front"], "bug", byId)).toEqual(["front"])
  })

  test("a team has the workspace's labels, its own and its parents'", () => {
    const team = (id: string, parentId: string | null) => ({ id, parentId }) as Team
    const teams = new Map([team("child", "parent"), team("parent", null), team("other", null)].map((t) => [t.id, t]))
    const found = teamLabels(labels, teams, "child").map((item) => item.id)
    expect(found).toEqual(["front", "back", "t1", "t2", "bug", "own", "inherited"])
  })
})

test("lists projects under each team, and finished ones only while picked", () => {
  const team = (id: string) => ({ id, name: id.toUpperCase() }) as Team
  const project = (id: string, status: string, teamIds: string[]) =>
    ({ id, name: id, description: "", color: "", status, teamIds, teamsComplete: true })
  const projects = [project("one", "started", ["b", "a"]), project("old", "completed", ["a"])]
  const names = (picked?: string) =>
    projectsByTeam(projects, [team("b"), team("a")], picked).map(
      (entry) => `${entry.team.name}: ${entry.projects.map((item) => item.id).join(" ")}`,
    )
  expect(names()).toEqual(["A: one", "B: one"])
  expect(names("old")).toEqual(["A: old one", "B: one"])
})

test("estimates use the team's scale", () => {
  const team = (estimation: string, estimateZero = false) =>
    ({ estimation, estimateZero, estimateExtended: false }) as Team
  expect(estimateValues(team("notUsed"))).toEqual([])
  expect(estimateValues(team("exponential", true))).toEqual([0, 1, 2, 4, 8, 16])
  expect(estimateLabel(team("tShirt"), 3)).toBe("M")
  expect(estimateLabel(team("fibonacci"), 3)).toBe("3")
})

test("reads typed dates, and refuses ones that do not exist", () => {
  expect(parseDay("2027-2-4")).toBe("2027-02-04")
  expect(parseDay("2027-02-30")).toBeNull()
  expect(parseDay("friday")).toBeNull()
})

test("offers each due date once", () => {
  const friday = new Date(2026, 5, 19)
  expect(dueChoices(friday).map((choice) => choice.id)).toEqual(["today", "tomorrow", "week", "twoWeeks"])
  expect(dueChoices(new Date(2026, 5, 15)).find((choice) => choice.id === "friday")?.day).toBe("2026-06-19")
})

test("a team's first status of a kind is its plain one", () => {
  const states = [state("review", "started", 5), state("doing", "started", 2), state("other", "started", 0, "b")]
  expect(firstState(states, "a", "started")?.id).toBe("doing")
  expect(firstState(states, "a", "completed")).toBe(undefined)
})
