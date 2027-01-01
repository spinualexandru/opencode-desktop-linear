import { expect, mock, test } from "bun:test"
import { createNavigation, scopeKey } from "../gui/navigation"
import manifest from "../gui/plugin.toml"
import type { ScreenDeps } from "../gui/screen"
import { createWork } from "../gui/work"
import type { Assignment, WorkDeps } from "../gui/work"
import type { Workspace } from "../gui/workspace"

mock.module("@opencode/ui", () => ({
  default: new Proxy({}, { get: () => (props: unknown, children: unknown) => ({ props, children }) }),
}))
const { createSidebar } = await import("../gui/sidebar")
const { createScreen } = await import("../gui/screen")
const { createProjects } = await import("../gui/projects")
const { createMilestones } = await import("../gui/milestones")
const { createSettings } = await import("../gui/settings")
const { createPicker } = await import("../gui/picker")

function signal<T extends unknown[] = []>() {
  let version = 0
  const callbacks: ((...args: T) => void)[] = []
  return {
    Connect: (callback: (...args: T) => void) => callbacks.push(callback),
    Version: () => version,
    Fire(...args: T) {
      version++
      callbacks.forEach((callback) => callback(...args))
    },
  }
}

function setup() {
  const saved = new Map<string, unknown>()
  function value<T>(key: string, initial: T) {
    if (!manifest.stores.some((store: { name: string }) => store.name === key)) throw new Error(`Unknown store: ${key}`)
    if (!saved.has(key)) saved.set(key, initial)
    const changed = signal()
    return {
      Get: () => saved.get(key) as T,
      Set: (next: T) => {
        saved.set(key, next)
        changed.Fire()
      },
      Version: changed.Version,
    } as StoreValue<T>
  }
  const view = { Memo: (_: string, __: string, build: () => unknown) => build(), Handler: (fn: unknown) => fn } as View
  const sessions = new Map<string, Partial<Session>>()
  const assignments = value<Record<string, Assignment>>("sessions", {})
  const services = {
    Store: { Value: (key: string, initial: unknown) => key === "sessions" ? assignments : value(key, initial) },
    Server: { OnEvent: signal },
    Sessions: {
      Get: (id: string, server: string) => sessions.get(`${server}/${id}`),
      Changed: signal<[Partial<Session>]>(),
    },
    Tabs: { Changed: signal() },
    I18n: { T: (key: string) => key, Number: String, List: String, Date: String },
    System: { Now: () => 0 },
    Dialog: { Open() {}, IsOpen: () => false },
  }
  let dialog: (view: View) => unknown
  const ctx = {
    GetService: (name: keyof typeof services) => services[name],
    CreateSignal: signal,
    CreateEditor() {
      let text = ""
      return {
        Submitted: signal(), Changed: signal(), KeyPressed: signal(),
        Text: () => text, SetText: (s: string) => text = s, Version: () => 0,
      }
    },
    AddPopover() {},
    AddDialog: (config: { render: typeof dialog }) => dialog = config.render,
  } as unknown as WindowContext
  const hiddenTeams = value("hidden-teams", ["hidden"])
  const projects = [
    { id: "p", name: "Alpha", teamIds: ["hidden", "t", "u"] },
    { id: "q", name: "Bravo", teamIds: ["t"] },
    { id: "r", name: "Empty", teamIds: ["t"], status: "completed" },
    { id: "s", name: "Hidden", teamIds: ["hidden"] },
  ]
  const milestones = projects.map(({ id }) => ({ id: `m${id}`, name: "Beta", projectId: id, sortOrder: 1 }))
  const teams = ["u", "t"].map((id) => ({ id, name: id }))
  const state = { id: "todo", teamId: "t", name: "Todo", type: "unstarted", position: 0 }
  const issues = ["a", "b", "c"].map((id) => ({
    id, identifier: id, title: id, priority: 1, stateId: "todo", teamId: "t", labelIds: [],
    projectId: id === "c" ? "q" : "p",
    projectMilestoneId: id === "b" ? null : id === "c" ? "mq" : "mp",
    assigneeId: id === "b" ? null : "me",
    updatedAt: "2026-01-01",
  }))
  const workspace = {
    changed: signal(),
    status: () => ({ tag: "connected", viewer: { id: "me" } }),
    catalog: () => ({ projects, milestones, teams, states: [state] }),
    visibleTeams: () => [...teams],
    team: (id: string) => teams.find((team) => team.id === id),
    project: (id: string) => projects.find((project) => project.id === id),
    milestone: (id: string) => milestones.find((item) => item.id === id),
    milestonesFor: (id: string) => milestones.filter((item) => item.projectId === id),
    issues: () => issues,
    state: () => state,
    user: () => undefined,
    isSyncing: () => false, syncedAt: () => 0, syncError: () => null,
    isProjectBusy: () => false, isMilestoneBusy: () => false,
  } as unknown as Workspace
  const reopen = () => createNavigation(ctx, workspace, hiddenTeams)
  const navigation = reopen()
  const page = { isOpen: () => true, open: mock(() => {}), sidebarRuler: () => null }
  const work = { ...createWork(ctx, { workspace } as WorkDeps), open: mock((_id: string) => {}) }
  const sidebar = createSidebar(ctx, workspace, navigation, page as unknown as Parameters<typeof createSidebar>[3], work)
  const screen = createScreen(ctx, {
    navigation, workspace,
    links: value("links", {}), activity: value("activity", {}),
    openCode: { changed: signal(), projects: () => [] },
    work,
  } as unknown as ScreenDeps)
  return {
    ctx, workspace, navigation, page, reopen, hiddenTeams, milestones, saved, services, view, projects, value,
    issues, assignments, work,
    change(id: string, status: SessionStatus, serverId = "local") {
      const session = { id, status, serverId, busy: status === "busy" }
      sessions.set(`${serverId}/${id}`, session)
      services.Sessions.Changed.Fire(session)
    },
    sidebar: () => controls(sidebar(view)),
    tasks: () => controls(screen.render(view, 1000)),
    dialog: () => controls(dialog(view)),
  }
}

test("projects expand independently to open active ticket sessions without changing the Tasks scope", () => {
  const { sidebar, change, assignments, work, page, reopen, issues, workspace } = setup()
  const local = { server: "local", model: null }
  assignments.Set({
    a: { ...local, sessionId: "one", model: { name: "Agent", key: "agent", effort: null, maker: null } },
    b: { ...local, sessionId: "two" },
    c: { ...local, sessionId: "three" },
    missing: { ...local, sessionId: "four" },
  })
  for (const id of ["one", "two", "three", "four"]) change(id, "busy")
  sidebar()["section:projects"].onPress()
  sidebar()["section:milestones"].onPress()
  expect(sidebar()["sessions:r"]).toBeUndefined()
  expect(sidebar()["sessions:milestone:mp"]).toBeUndefined()
  expect(sidebar()["session:a"]).toBeUndefined()
  sidebar()["sessions:p"].onPress()
  const list = sidebar()["rows:projects"]
  expect(Array.from({ length: list.count }, (_, i) => list.rowKey(i))).toEqual(["p", "session:a", "session:b", "q", "r"])
  expect(sidebar()["session:a"].label).toContain("Agent")
  sidebar()["session:b"].onPress()
  expect(work.open).toHaveBeenCalledWith("b")
  expect(page.open).not.toHaveBeenCalled()
  sidebar()["sessions:q"].onPress()
  sidebar()["sessions:p"].onPress()
  expect(reopen().expanded.Get()).toContain("sessions:q")
  expect(sidebar()["session:a"]).toBeUndefined()
  expect(sidebar()["session:c"]).toBeDefined()
  issues[0]!.projectId = "q"
  workspace.changed.Fire()
  expect(sidebar()["session:a"]).toBeDefined()
  sidebar()["visibility:q"].onPress()
  expect(sidebar()["session:a"]).toBeUndefined()
  expect(sidebar()["session:c"]).toBeUndefined()
})

test("session changes invalidate sidebar rows for questions, permissions, stops and reassignment", () => {
  const { sidebar, change, assignments } = setup()
  sidebar()["section:projects"].onPress()
  const initial = sidebar()["rows:projects"].version
  change("one", "busy", "remote")
  assignments.Set({ a: { server: "remote", sessionId: "one", model: null } })
  expect(sidebar()["rows:projects"].version).not.toBe(initial)
  change("one", "waiting-permission", "remote")
  expect(sidebar()["sessions:p"].label).toContain("work.status.waiting-permission")
  expect(sidebar()["session:a"]).toBeUndefined()
  sidebar()["sessions:p"].onPress()
  let version = sidebar()["rows:projects"].version
  for (const status of ["waiting-question", "waiting-permission", "busy"] as const) {
    change("one", status, "remote")
    const rows = sidebar()
    expect(rows["rows:projects"].version).not.toBe(version)
    expect(rows["session:a"].label).toContain(`work.status.${status}`)
    version = rows["rows:projects"].version
  }
  change("one", "idle", "remote")
  expect(sidebar()["rows:projects"].version).not.toBe(version)
  expect(sidebar()["session:a"]).toBeUndefined()
  expect(sidebar()["sessions:p"]).toBeUndefined()
  change("one", "error", "remote")
  expect(sidebar()["session:a"]).toBeUndefined()
  change("one", "busy", "remote")
  expect(sidebar()["session:a"]).toBeDefined()
  assignments.Set({ a: { server: "remote", sessionId: "unknown", model: null } })
  expect(sidebar()["session:a"]).toBeUndefined()
})

// Materialize the host's virtual lists so tests exercise the real row handlers.
function controls(tree: unknown) {
  const result: Record<string, any> = {}
  function visit(node: any) {
    if (Array.isArray(node)) return node.forEach(visit)
    const props = node?.props
    if (props?.key) result[props.key] = props
    if (props?.renderRow) for (let i = 0; i < props.count; i++) visit(props.renderRow(i))
    if (node?.children) visit(node.children)
  }
  visit(tree)
  return result
}

test("an unmatched Links search creates and links a project without leaving the row", async () => {
  const { ctx, workspace, navigation, hiddenTeams, services, view, projects, value } = setup()
  const links = value<Record<string, string>>("links", {})
  links.Set({ repo: "p", other: "q" })
  let open = ""
  const dialogs = new Map<string, (view: View) => unknown>()
  let pickerView!: (view: View) => unknown
  Object.assign(ctx, {
    AddDialog: ({ id, render }) => dialogs.set(id, render),
    AddPopover: ({ render }) => pickerView = render,
  })
  Object.assign(services, {
    Dialog: { Open: (id: string) => open = id, IsOpen: (id: string) => open === id, Close: () => open = "" },
    Popover: { Open() {}, Close() {} },
  })
  Object.assign(workspace, {
    catalog: ((catalog) => () => ({ ...catalog(), labels: [] }))(workspace.catalog),
    isTemporary: () => false, isComplete: () => true,
    createProject: async (input) => {
      const project = { ...input, id: "created" }
      projects.push(project)
      return project
    },
  })
  const openCode = { changed: signal(), refresh() {}, projects: () => [{ key: "repo", name: "Repo", directory: "/repo" }] }
  const render = createSettings(ctx, { workspace, navigation, hiddenTeams, links, picker: createPicker(ctx), openCode } as Parameters<typeof createSettings>[1])
  const settings = () => controls(render(view))
  settings()["linear-tabs"].onChange({ value: "links" })
  const openPicker = () => {
    const previous = globalThis.task
    try {
      Object.assign(globalThis, { task: { defer() {} } })
      settings()["link:repo"].onPress()
    } finally {
      if (previous) globalThis.task = previous
      else Reflect.deleteProperty(globalThis, "task")
    }
  }
  openPicker()
  const picker = () => controls(pickerView(view))
  const search = picker()["picker-filter"].editor
  for (const text of ["   ", "alpha"]) {
    search.SetText(text)
    expect(picker()["picker-create"]).toBeUndefined()
  }
  search.SetText("  My New Project  ")
  picker()["picker-create"].onPress()
  const dialog = () => controls(dialogs.get(open)!(view))
  expect(dialog()["project-name"].editor.Text()).toBe("My New Project")
  dialog()["project-cancel"].onPress()
  expect(links.Get().repo).toBe("p")
  openPicker()
  search.SetText("My New Project")
  search.Submitted.Fire()
  dialog()["project-team:t"].onChange({ checked: true })
  dialog()["project-submit"].onPress()
  await Promise.resolve()
  expect(open).toBe("")
  expect(settings()["linear-tabs"].value).toBe("links")
  expect(links.Get()).toEqual({ repo: "created", other: "q" })
})

test("catalog rows include empty projects and identify milestone parents, respecting hidden teams", () => {
  const { sidebar, navigation, reopen, hiddenTeams, workspace, milestones } = setup()
  expect(sidebar()["rows:projects"]).toBeUndefined()
  sidebar()["section:projects"].onPress()
  sidebar()["section:milestones"].onPress()
  expect(reopen().expanded.Get()).toEqual(["projects", "milestones"])
  expect(navigation.items("projects").map(scopeKey)).toEqual(["p", "q", "r"])
  expect(sidebar()["open:milestone:mp"].label).toBe("Beta · Alpha")
  expect(sidebar()["open:milestone:mq"].label).toBe("Beta · Bravo")
  expect(sidebar()["open:milestone:ms"]).toBeUndefined()
  sidebar()["open:milestone:mp"].onPress()
  milestones.shift()
  workspace.changed.Fire()
  expect(navigation.scope()).toBeUndefined()
  sidebar()["open:p"].onPress()
  hiddenTeams.Set(["hidden", "t", "u"])
  workspace.changed.Fire()
  expect(navigation.scope()).toBeUndefined()
  expect(navigation.items("projects")).toEqual([])
})

test("sidebar pins share Tasks pins, and independently hidden rows can be restored in Settings", () => {
  const { ctx, sidebar, tasks, navigation, workspace, reopen } = setup()
  sidebar()["section:projects"].onPress()
  sidebar()["section:milestones"].onPress()
  tasks()["pin:q"].onPress()
  expect(navigation.items("projects").map(scopeKey)).toEqual(["q", "p", "r"])
  sidebar()["sidebar-pin:q"].onPress()
  expect(tasks()["pin:q"].pressed).toBe(false)
  sidebar()["sidebar-pin:milestone:mq"].onPress()
  expect(navigation.items("milestones").map(scopeKey)[0]).toBe("milestone:mq")
  sidebar()["visibility:q"].onPress()
  sidebar()["visibility:milestone:mp"].onPress()
  expect(sidebar()["open:q"]).toBeUndefined()
  expect(tasks()["task:c"]).toBeDefined()
  const next = reopen()
  expect(next.hidden.Get()).toEqual(["q", "milestone:mp"])
  expect(next.items("milestones").map(scopeKey)).toEqual(["milestone:mq", "milestone:mr"])
  const projects = createProjects(ctx, workspace, next)
  controls(projects.render())["visibility:q"].onPress()
  const milestones = createMilestones(ctx, workspace, next)
  controls(milestones.render())["milestone-project"].onChange({ value: "p" })
  controls(milestones.render())["visibility:milestone:mp"].onPress()
  expect(reopen().hidden.Get()).toEqual([])
})

test("scope filters both views, combines with user filters, and clears without changing saved folds", () => {
  const { sidebar, tasks, page, saved, dialog } = setup()
  saved.set("collapsed", ["p"])
  sidebar()["section:projects"].onPress()
  sidebar()["section:milestones"].onPress()
  sidebar()["open:p"].onPress()
  expect(page.open).toHaveBeenCalledTimes(1)
  expect(tasks().list.count).toBe(3)
  expect(tasks()["task:c"]).toBeUndefined()
  sidebar()["open:milestone:mp"].onPress()
  expect(tasks().list.count).toBe(2)
  expect(tasks()["task:a"]).toBeDefined()
  tasks().mode.onChange({ value: "board" })
  expect(tasks()["card:a"]).toBeDefined()
  expect(tasks()["card:b"]).toBeUndefined()
  expect(tasks()["card:c"]).toBeUndefined()
  tasks()["new-task"].onPress()
  expect(dialog()["new-team"].value).toBe("t")
  expect(dialog()["new-project"].value).toBe("p")
  expect(dialog()["new-milestone"].value).toBe("mp")
  dialog()["new-team"].onChange({ value: "u" })
  expect(dialog()["new-milestone"].value).toBe("mp")
  tasks()["clear-scope"].onPress()
  expect(tasks()["card:c"]).toBeDefined()
  expect(tasks()["card:a"]).toBeUndefined()
  saved.set("only-mine", true)
  sidebar()["open:p"].onPress()
  expect(tasks()["card:a"]).toBeDefined()
  expect(tasks()["card:b"]).toBeUndefined()
  sidebar()["open:r"].onPress()
  expect(tasks().lanes).toBeUndefined()
  tasks()["new-task"].onPress()
  expect(dialog()["new-project"].value).toBe("r")
  expect(dialog()["new-milestone"].value).toBe("none")
  sidebar()["open-tasks"].onPress()
  expect(tasks()["clear-scope"]).toBeUndefined()
  expect(saved.get("only-mine")).toBe(true)
  expect(saved.get("collapsed")).toEqual(["p"])
})
