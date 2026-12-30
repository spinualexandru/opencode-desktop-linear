import { describe, expect, test } from "bun:test"
import { apiUrlFrom, createLinear, LINEAR_API, LinearError } from "../gui/linear"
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
