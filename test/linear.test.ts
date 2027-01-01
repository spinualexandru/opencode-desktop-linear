import { describe, expect, test } from "bun:test"
import { apiUrlFrom, createLinear, LINEAR_API, LinearError, QUERIES } from "../gui/linear"
import type { Reply } from "../gui/linear"

const raw = (id: string, fields = {}) => ({
  id,
  identifier: id,
  title: id,
  url: "",
  priority: 0,
  estimate: null,
  dueDate: null,
  createdAt: "",
  updatedAt: "",
  archivedAt: null,
  trashed: null,
  labelIds: [],
  state: { id: "s" },
  team: { id: "t" },
  project: null,
  assignee: null,
  ...fields,
})
const page = (nodes: unknown[], endCursor: string | null): Reply => ({
  status: 200,
  json: { data: { issues: { nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } } } },
})
const answering = (...replies: Reply[]) => {
  const sent: Record<string, any>[] = []
  const linear = createLinear(async ({ variables }) => {
    sent.push(variables)
    return replies[sent.length - 1]!
  })
  return { linear, sent }
}

test("reads every page", async () => {
  const { linear, sent } = answering(page([raw("1")], "next"), page([raw("2")], null))
  const result = await linear.issues({ hiddenTeams: [] })
  expect(result.issues.map((issue) => issue.id)).toEqual(["1", "2"])
  expect(result.complete).toBe(true)
  expect(sent.map((variables) => variables.after)).toEqual([null, "next"])
})

test("the catalog paginates milestones independently of projects", async () => {
  const cursors: unknown[] = []
  const empty = { nodes: [], pageInfo: { hasNextPage: false } }
  const linear = createLinear(async ({ query, variables }) => {
    if (query === QUERIES.milestones) {
      cursors.push(variables.after)
      const id = variables.after ? "b" : "a"
      const projectMilestones = {
        nodes: [{ id, project: { id: "p" }, name: id, description: null, targetDate: null, sortOrder: 1 }],
        pageInfo: { hasNextPage: id === "a", endCursor: id },
      }
      return { status: 200, json: { data: { projectMilestones } } }
    }
    const data = {
      viewer: {}, organization: {}, teams: empty, workflowStates: empty, issueLabels: empty, users: empty, projects: empty,
    }
    return { status: 200, json: { data } }
  })
  expect((await linear.catalog()).milestones.map(({ id, projectId }) => [id, projectId])).toEqual([["a", "p"], ["b", "p"]])
  expect(cursors).toEqual([null, "a"])
})

test("tells archived and deleted tasks apart when reading changes", async () => {
  const nodes = [raw("kept"), raw("archived", { archivedAt: "2026-01-01" }), raw("deleted", { trashed: true })]
  const { linear, sent } = answering(page(nodes, null))
  const result = await linear.issues({ hiddenTeams: ["x"], since: "2026-01-01" })
  expect(result.issues.map((issue) => issue.id)).toEqual(["kept"])
  expect(result.gone).toEqual(["archived", "deleted"])
  expect(sent[0]).toMatchObject({
    archived: true,
    filter: { team: { id: { nin: ["x"] } }, updatedAt: { gte: "2026-01-01" } },
  })
})

test("creates a task with its team and optional fields, then sends only its id to trash it", async () => {
  const input = { teamId: "t", title: "Test", projectId: "p", description: "**Details**" }
  const issue = raw("abc", { identifier: "T-1", title: "Test", project: { id: "p" } })
  const { linear, sent } = answering(
    { status: 200, json: { data: { issueCreate: { success: true, issue } } } },
    { status: 200, json: { data: { issueDelete: { success: true } } } },
  )
  const created = await linear.create(input)
  expect(created).toMatchObject({ id: "abc", identifier: "T-1", teamId: "t", projectId: "p", stateId: "s" })
  await linear.delete(created.id)
  expect(sent).toEqual([{ input }, { id: "abc" }])
})

test("creates, patches and trashes a project with Linear's project inputs", async () => {
  const input = { name: "Website", description: "New site", teamIds: ["a", "b"] }
  const project = {
    id: "p", name: input.name, description: input.description, color: "#123456", status: { type: "started" },
    teams: { nodes: [{ id: "a" }, { id: "b" }], pageInfo: { hasNextPage: false } },
  }
  const patch = { description: "" }
  const changed = { ...project, ...patch, teams: { ...project.teams, pageInfo: { hasNextPage: true } } }
  const { linear, sent } = answering(
    { status: 200, json: { data: { projectCreate: { success: true, project } } } },
    { status: 200, json: { data: { projectUpdate: { success: true, project: changed } } } },
    { status: 200, json: { data: { projectDelete: { success: true } } } },
  )
  const created = await linear.createProject(input)
  expect(created).toEqual({ ...input, id: "p", status: "started", color: project.color, teamsComplete: true })
  expect(await linear.updateProject(created.id, patch)).toEqual({ ...created, description: "", teamsComplete: false })
  await linear.deleteProject(created.id)
  expect(sent).toEqual([{ input }, { id: "p", input: patch }, { id: "p" }])
})

test("rejects unsuccessful project mutations and missing projects", async () => {
  const { linear } = answering(
    { status: 200, json: { data: { projectCreate: { success: true, project: null } } } },
    { status: 200, json: { data: { projectUpdate: { success: false } } } },
    { status: 200, json: { data: { projectDelete: { success: false } } } },
  )
  await expect(linear.createProject({ name: "Test", teamIds: ["t"] })).rejects.toBeInstanceOf(LinearError)
  await expect(linear.updateProject("p", { name: "New" })).rejects.toBeInstanceOf(LinearError)
  await expect(linear.deleteProject("p")).rejects.toBeInstanceOf(LinearError)
})

test("a task whose project is in the trash has no active project or milestone", async () => {
  const { linear } = answering(page([raw("task", { project: { id: "p", trashed: true }, projectMilestone: { id: "m" } })], null))
  const result = await linear.issues({ hiddenTeams: [] })
  expect(result.issues[0]?.projectId).toBeNull()
  expect(result.issues[0]?.projectMilestoneId).toBeNull()
})

test("rejects unsuccessful mutations and missing created tasks", async () => {
  const { linear } = answering(
    { status: 200, json: { data: { issueCreate: { success: true, issue: null } } } },
    { status: 200, json: { data: { issueCreate: { success: false, issue: raw("abc") } } } },
    { status: 200, json: { data: { issueDelete: { success: false } } } },
  )
  const input = { teamId: "t", title: "Test" }
  await expect(linear.create(input)).rejects.toBeInstanceOf(LinearError)
  await expect(linear.create(input)).rejects.toBeInstanceOf(LinearError)
  await expect(linear.delete("abc")).rejects.toBeInstanceOf(LinearError)
})

describe("failures", () => {
  const kindOf = async (reply: Reply) => {
    const error = await answering(reply).linear.viewer().catch((reason) => reason)
    expect(error).toBeInstanceOf(LinearError)
    return error.kind
  }
  const failing = (status: number, code: string) => ({
    status,
    json: { errors: [{ message: "no", extensions: { code } }] },
  })

  test("have a kind the interface can act on", async () => {
    expect(await kindOf({ status: 0, error: "offline" })).toBe("network")
    expect(await kindOf(failing(400, "AUTHENTICATION_ERROR"))).toBe("auth")
    expect(await kindOf({ status: 401 })).toBe("auth")
    expect(await kindOf(failing(400, "RATELIMITED"))).toBe("rate-limit")
    expect(await kindOf(failing(200, "INVALID_INPUT"))).toBe("api")
  })
})

test("sends the API key to Linear or this computer only", () => {
  expect(apiUrlFrom(undefined)).toBe(LINEAR_API)
  expect(apiUrlFrom("http://127.0.0.1:4612/graphql")).toBe("http://127.0.0.1:4612/graphql")
  for (const url of ["https://evil.example/graphql", "http://127.0.0.1:80@evil.example/", "http://localhost.evil.example:80/"])
    expect(apiUrlFrom(url)).toBe(LINEAR_API)
})
