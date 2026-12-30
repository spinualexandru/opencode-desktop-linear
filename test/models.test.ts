import { describe, expect, test } from "bun:test"
import { effortLabel, effortOf, effortScale, listModels, makerOf, readModels, taskPrompt, withUsed } from "../gui/models"
import type { RawModel } from "../gui/models"

const NOW = Date.parse("2026-06-15T12:00:00.000Z")
const monthsAgo = (months: number) => NOW - months * 30 * 86_400_000

const raw = (providerID: string, id: string, extra: Partial<RawModel> = {}): RawModel => ({
  id,
  providerID,
  name: id,
  enabled: true,
  family: id,
  variants: [{ id: "high" }, { id: "low" }, { id: "medium" }],
  cost: [{ input: 1 }],
  time: { released: monthsAgo(1) },
  ...extra,
})
const PROVIDERS = [
  { id: "anthropic", name: "Anthropic" },
  { id: "openai", name: "OpenAI" },
  { id: "opencode", name: "OpenCode", integrationID: "opencode" },
  { id: "console-x", name: "Acme / Bedrock", integrationID: "opencode" },
]
const read = (...models: RawModel[]) => readModels(models, PROVIDERS, NOW)
const keys = (options: Partial<Parameters<typeof listModels>[1]>, ...models: RawModel[]) =>
  listModels(read(...models), { favorites: [], used: [], search: "", asked: null, ...options }).map((section) => [
    section.heading,
    ...section.rows.map((row) => row.model.id),
  ])

describe("reading models", () => {
  test("leaves out what cannot chat or is turned off", () => {
    const models = read(raw("openai", "a"), raw("openai", "b", { enabled: false }), raw("openai", "c", { type: "image" }))
    expect(models.map((model) => model.id)).toEqual(["a"])
  })

  test("hides all but the newest of a family, except its other speeds and free models", () => {
    const models = read(
      raw("openai", "gpt-6", { family: "gpt" }),
      raw("openai", "gpt-6-fast", { family: "gpt" }),
      raw("openai", "gpt-5", { family: "gpt", time: { released: monthsAgo(3) } }),
      raw("openai", "gpt-4", { family: "old", time: { released: monthsAgo(9) } }),
      raw("opencode", "x-free", { time: { released: monthsAgo(9) }, cost: [{ input: 0 }] }),
    )
    expect(models.filter((model) => !model.hidden).map((model) => model.id).sort()).toEqual(["gpt-6", "gpt-6-fast", "x-free"])
  })

  test("starts with the provider's effort, then medium, then none", () => {
    const [preset, medium, none] = read(
      raw("openai", "a", { experimental: { defaultVariant: "low" } }),
      raw("openai", "b"),
      raw("openai", "c", { variants: [{ id: "high" }] }),
    )
    expect([preset!.effort, medium!.effort, none!.effort]).toEqual(["low", "medium", null])
    expect(medium!.efforts).toEqual(["low", "medium", "high"])
  })

  test("says free once", () => {
    const [model] = read(raw("opencode", "flint-free", { name: "Flint Free", cost: [{ input: 0 }] }))
    expect([model!.name, model!.free, model!.account]).toEqual(["Flint", true, "free"])
  })
})

describe("listing models", () => {
  const all = [raw("anthropic", "opus"), raw("openai", "gpt-10"), raw("openai", "gpt-9"), raw("console-x", "nova")]

  test("goes by provider, the known ones first", () => {
    expect(keys({}, ...all)).toEqual([
      ["provider", "gpt-9", "gpt-10"],
      ["provider", "opus"],
      ["console", "nova"],
    ])
  })

  test("leads with favorites and up to three recent models that are not among them", () => {
    const used = ["openai:gpt-9", "anthropic:opus", "gone:x", "openai:gpt-10", "console-x:nova"].map((key) => ({
      key,
      effort: null,
    }))
    expect(keys({ favorites: ["anthropic:opus"], used }, ...all).slice(0, 2)).toEqual([
      ["favorites", "opus"],
      ["recent", "gpt-9", "gpt-10", "nova"],
    ])
  })

  test("a search finds words in any order, and hidden models", () => {
    const old = raw("openai", "gpt-4", { time: { released: monthsAgo(20) } })
    expect(keys({}, old)).toEqual([])
    expect(keys({ search: "4 openai" }, ...all, old)).toEqual([["provider", "gpt-4"]])
  })
})

describe("efforts", () => {
  const [model] = read(raw("openai", "a"))
  const used = [{ key: "openai:a", effort: "low" }]

  test("the one asked for wins, then the last one used", () => {
    expect(effortOf(model!, "high", used)).toBe("high")
    expect(effortOf(model!, "max", used)).toBe("low")
    expect(effortOf(model!, null, [])).toBe("medium")
  })

  test("are in order and named as the app names them", () => {
    expect(effortScale(["max", "zeta", "low", "default", "xhigh"])).toEqual(["low", "xhigh", "max", "zeta"])
    expect(["xhigh", "high-reasoning"].map(effortLabel)).toEqual(["XHigh", "High Reasoning"])
  })
})

test("a used model moves to the front", () => {
  const used = [
    { key: "a", effort: null },
    { key: "b", effort: "low" },
  ]
  expect(withUsed(used, "b", "high")).toEqual([
    { key: "b", effort: "high" },
    { key: "a", effort: null },
  ])
})

test("makers are known by family or id", () => {
  expect(makerOf("anthropic/claude-opus")).toBe("anthropic")
  expect(makerOf("o3-mini")).toBe("openai")
  expect(makerOf("step-3.5")).toBe("stepfun")
  expect(makerOf("stepwise")).toBe(null)
  expect(makerOf("custom", "gemini-pro")).toBe("google")
})

describe("the prompt", () => {
  const issue = { identifier: "ENG-1", title: "Fix it", url: "https://linear.app/x/issue/ENG-1" }

  test("has what is known about the task", () => {
    expect(taskPrompt(issue, " Steps\n", { project: "Web", priority: "High", labels: ["Bug", "UI"], dueDate: null })).toBe(
      "Work on this Linear task: ENG-1 Fix it\n\nhttps://linear.app/x/issue/ENG-1\nProject: Web\nPriority: High\nLabels: Bug, UI\n\nSteps",
    )
  })

  test("leaves out what is not", () => {
    expect(taskPrompt(issue, "", { project: null, priority: null, labels: [], dueDate: null })).toBe(
      "Work on this Linear task: ENG-1 Fix it\n\nhttps://linear.app/x/issue/ENG-1",
    )
  })
})
