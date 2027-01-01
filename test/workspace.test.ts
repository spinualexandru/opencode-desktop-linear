import { afterEach, expect, test } from "bun:test"
import { QUERIES } from "../gui/linear"
import type { Milestone, Project, Send, Viewer } from "../gui/linear"
import { createWorkspace } from "../gui/workspace"

const originalTask = Object.getOwnPropertyDescriptor(globalThis, "task")
afterEach(() => {
  if (originalTask) Object.defineProperty(globalThis, "task", originalTask)
  else Reflect.deleteProperty(globalThis, "task")
})

const viewer: Viewer = { id: "me", name: "Me", organization: "Org", organizationId: "org" }
const old = { id: "old", teamId: "t", title: "Old", identifier: "T-1", updatedAt: "2026-01-01", projectMilestoneId: null }
const raw = { ...old, archivedAt: null, team: { id: "t" }, state: { id: "s" }, labelIds: [] }
const created = { ...raw, id: "new", title: "New", identifier: "T-2", updatedAt: "2026-01-03" }
const page = (nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false } })
const reply = (data: unknown) => ({ status: 200, json: { data } })
const project: Project = {
  id: "p", name: "Website", description: "New site", color: "#123456", status: "started", teamIds: ["t"], teamsComplete: true,
}
const rawProject = { ...project, status: { type: project.status }, teams: page([{ id: "t" }]) }
const milestone: Milestone = {
  id: "m", projectId: "p", name: "Beta", description: "Test", targetDate: "2027-01-02", sortOrder: 2,
}
const rawMilestone = { ...milestone, project: { id: "p" } }
const assigned = { ...raw, project: { id: "p" }, projectMilestone: { id: "m" } }

// Start from a saved copy, with a controllable host clock and no live requests.
async function setup(send: Send, projects: Project[] = [], milestones: Milestone[] = []) {
  let now = 100_000
  let save = async () => {}
  let cache = {
    version: 1,
    fullAt: now,
    syncedAt: now,
    complete: true,
    issues: [projects.length ? { ...old, projectId: projects[0]!.id, projectMilestoneId: milestones[0]?.id ?? null } : old],
    catalog: { viewer, teams: [{ id: "t" }, { id: "hidden" }], states: [], projects, milestones, labels: [], users: [] },
  }
  const errors: string[] = []
  let onChange = () => {}
  const services = {
    App: {
      ReadDataFileAsync: async () => JSON.stringify(cache),
      WriteDataFileAsync: async (_: string, text: string) => {
        cache = JSON.parse(text)
      },
    },
    Http: { FetchAsync: ({ json }: { json: Parameters<Send>[0] }) => send(json) },
    Secrets: { GetAsync: async () => "fake" },
    System: { Now: () => now },
    I18n: { T: (key: string) => key },
    Toast: { Error: (key: string) => errors.push(key) },
  }
  const ctx = {
    options: {},
    GetService: (name: keyof typeof services) => services[name],
    CreateSignal: () => ({ Fire: () => onChange() }),
  } as unknown as WindowContext
  const store = <T>(value: T) =>
    ({ Get: () => value, Set: (next: T) => { value = next }, Changed: { Connect() {} } }) as StoreValue<T>
  const links = store<Record<string, string>>({ a: "p", b: "p", c: "other" })
  const workspace = createWorkspace(ctx, { connection: store<Viewer | null>(viewer), hiddenTeams: store(["hidden"]), links })
  Object.assign(globalThis, { task: { cancel() {}, delay: (_: number, run: typeof save) => (save = run) } })
  await workspace.start()
  return {
    workspace,
    errors,
    links,
    cache: () => cache,
    saved: async () => {
      await save()
      return cache.issues.map((issue) => issue.id)
    },
    refresh: (full = false) => {
      const synced = Promise.withResolvers<void>()
      onChange = () => {
        if (!workspace.isSyncing()) synced.resolve()
      }
      now += 20_000
      if (full) workspace.sync()
      else workspace.refresh()
      return synced.promise
    },
  }
}

test("project writes validate names and teams, cache server records and survive a late catalog read", async () => {
  const sent: Record<string, unknown>[] = []
  const reading = Promise.withResolvers<void>()
  const { workspace, refresh, saved, cache } = await setup(async ({ query, variables }) => {
    if (query === QUERIES.createProject) {
      sent.push(variables)
      return reply({ projectCreate: { success: true, project: rawProject } })
    }
    if (query === QUERIES.updateProject) {
      sent.push(variables)
      return reply({ projectUpdate: { success: true, project: { ...rawProject, name: "Site" } } })
    }
    await reading.promise
    const empty = page([])
    return reply({
      viewer, organization: {}, teams: page([{ id: "t" }]), workflowStates: empty,
      issueLabels: empty, users: empty, projects: empty, projectMilestones: empty, issues: page([raw]),
    })
  })
  const syncing = refresh(true)
  expect(await workspace.createProject({ name: "  ", teamIds: ["t"] })).toBeNull()
  expect(await workspace.createProject({ name: "Site", teamIds: [] })).toBeNull()
  expect(await workspace.createProject({ name: "Site", teamIds: ["unknown"] })).toBeNull()
  expect(await workspace.createProject({ name: " Website ", teamIds: ["t"] })).toEqual(project)
  expect(await workspace.updateProject("p", { name: " " })).toBeNull()
  expect(await workspace.updateProject("p", { teamIds: [] })).toBeNull()
  expect(await workspace.updateProject("p", { name: " Site " })).toEqual({ ...project, name: "Site" })
  expect(sent).toEqual([{ input: { name: "Website", teamIds: ["t"] } }, { id: "p", input: { name: "Site" } }])
  reading.resolve()
  await syncing
  expect(workspace.syncError()).toBeNull()
  expect(workspace.project("p")?.name).toBe("Site")
  expect(workspace.catalog().projects).toEqual([{ ...project, name: "Site" }])
  await saved()
  expect(cache().catalog.projects).toEqual(workspace.catalog().projects)
})

test("project deletion cleans every matching link and task even when older reads arrive later", async () => {
  const reading = Promise.withResolvers<void>()
  const { workspace, refresh, saved, cache, links } = await setup(async ({ query }) => {
    if (query === QUERIES.deleteProject) return reply({ projectDelete: { success: true } })
    await reading.promise
    const issue = assigned
    const empty = page([])
    return reply({
      viewer, organization: {}, teams: page([{ id: "t" }]), workflowStates: empty,
      issueLabels: empty, users: empty, projects: page([rawProject]), projectMilestones: page([rawMilestone]),
      issues: page([issue]), issue,
    })
  }, [project], [milestone])
  const syncing = refresh(true)
  const loading = workspace.details(old.id)
  const deleting = workspace.deleteProject(project.id)
  expect(workspace.isProjectBusy(project.id)).toBe(true)
  expect(links.Get()).toEqual({ a: "p", b: "p", c: "other" })
  expect(await workspace.deleteProject(project.id)).toBe(false)
  expect(await deleting).toBe(true)
  expect(workspace.issue(old.id)?.projectId).toBeNull()
  expect(links.Get()).toEqual({ c: "other" })
  reading.resolve()
  await Promise.all([syncing, loading])
  expect(workspace.syncError()).toBeNull()
  expect(workspace.project(project.id)).toBeUndefined()
  expect(workspace.catalog().projects).toEqual([])
  expect(workspace.catalog().milestones).toEqual([])
  expect(workspace.issue(old.id)?.projectId).toBeNull()
  await saved()
  expect(cache().catalog.projects).toEqual([])
  expect(cache().issues[0]).toMatchObject({ id: old.id, projectId: null, projectMilestoneId: null })
})

test("incomplete team lists cannot be replaced and failures preserve projects, tasks and links", async () => {
  const partial = { ...project, teamsComplete: false }
  const { workspace, errors, links } = await setup(async () => ({ status: 0, error: "offline" }), [partial])
  expect(await workspace.updateProject(project.id, { teamIds: ["t"] })).toBeNull()
  expect(errors).toEqual([])
  expect(await workspace.createProject({ name: "New", teamIds: ["t"] })).toBeNull()
  expect(await workspace.updateProject(project.id, { name: "New" })).toBeNull()
  expect(await workspace.deleteProject(project.id)).toBe(false)
  expect(workspace.isProjectBusy(project.id)).toBe(false)
  expect(workspace.catalog().projects).toEqual([partial])
  expect(workspace.issue(old.id)?.projectId).toBe(project.id)
  expect(links.Get()).toEqual({ a: "p", b: "p", c: "other" })
  expect(errors).toEqual(["project.createFailed", "project.updateFailed", "project.deleteFailed"])
})

test("milestone writes validate input and survive an older catalog response", async () => {
  const reading = Promise.withResolvers<void>()
  const sent: Record<string, unknown>[] = []
  const { workspace, refresh, saved, cache } = await setup(async ({ query, variables }) => {
    if (query === QUERIES.createMilestone) {
      sent.push(variables)
      return reply({ projectMilestoneCreate: { success: true, projectMilestone: rawMilestone } })
    }
    if (query === QUERIES.updateMilestone) {
      sent.push(variables)
      const updated = { ...rawMilestone, name: "Launch", targetDate: null }
      return reply({ projectMilestoneUpdate: { success: true, projectMilestone: updated } })
    }
    await reading.promise
    const empty = page([])
    return reply({
      viewer, organization: {}, teams: page([{ id: "t" }]), workflowStates: empty,
      issueLabels: empty, users: empty, projects: page([rawProject]), issues: page([raw]),
      projectMilestones: page([{ ...rawMilestone, id: "first", sortOrder: 1 }]),
    })
  }, [project])
  const syncing = refresh(true)
  expect(await workspace.createMilestone({ name: "Beta", projectId: "gone" })).toBeNull()
  expect(await workspace.createMilestone({ name: "Beta", projectId: "p", targetDate: "2027-02-29" })).toBeNull()
  expect(await workspace.createMilestone({ name: " Beta ", projectId: "p" })).toEqual(milestone)
  expect(await workspace.updateMilestone("m", { name: " " })).toBeNull()
  expect(await workspace.updateMilestone("m", { description: "" })).toBeNull()
  const patch = { name: "Launch", targetDate: null }
  expect(await workspace.updateMilestone("m", patch)).toEqual({ ...milestone, ...patch })
  expect(sent).toEqual([{ input: { name: "Beta", projectId: "p" } }, { id: "m", input: patch }])
  reading.resolve()
  await syncing
  expect(workspace.syncError()).toBeNull()
  expect(workspace.milestonesFor("p").map((item) => item.id)).toEqual(["first", "m"])
  expect(workspace.milestone("m")?.name).toBe("Launch")
  await saved()
  expect(cache().catalog.milestones).toEqual(workspace.catalog().milestones)
})

test("milestone deletion preserves the project and tasks, including late task responses", async () => {
  const reading = Promise.withResolvers<void>()
  const { workspace, saved, cache, links } = await setup(async ({ query, variables }) => {
    if (query === QUERIES.deleteMilestone) {
      expect(variables).toEqual({ id: "m" })
      return reply({ projectMilestoneDelete: { success: true } })
    }
    await reading.promise
    return reply({ issue: assigned })
  }, [project], [milestone])
  const loading = workspace.details(old.id)
  const deleting = workspace.deleteMilestone("m")
  expect(workspace.isMilestoneBusy("m")).toBe(true)
  expect(await workspace.deleteMilestone("m")).toBe(false)
  expect(await deleting).toBe(true)
  reading.resolve()
  await loading
  expect(workspace.milestone("m")).toBeUndefined()
  expect(workspace.issue(old.id)).toMatchObject({ projectId: "p", projectMilestoneId: null })
  expect(links.Get().a).toBe("p")
  await saved()
  expect(cache().catalog.milestones).toEqual([])
  expect(cache().issues[0]).toMatchObject({ projectId: "p", projectMilestoneId: null })
})

test("unsuccessful milestone mutations preserve assignments", async () => {
  const { workspace, errors } = await setup(async () => reply({
    projectMilestoneCreate: { success: true, projectMilestone: null },
    projectMilestoneUpdate: { success: false },
    projectMilestoneDelete: { success: false },
  }), [project], [milestone])
  expect(await workspace.createMilestone({ projectId: "p", name: "New" })).toBeNull()
  expect(await workspace.updateMilestone("m", { name: "New" })).toBeNull()
  expect(await workspace.deleteMilestone("m")).toBe(false)
  expect(workspace.isMilestoneBusy("m")).toBe(false)
  expect(workspace.milestone("m")).toEqual(milestone)
  expect(workspace.issue(old.id)?.projectMilestoneId).toBe("m")
  expect(errors).toEqual(["milestone.createFailed", "milestone.updateFailed", "milestone.deleteFailed"])
})

test("only milestones from the task project can be assigned, and changing project clears the milestone", async () => {
  const sent: Record<string, unknown>[] = []
  const other = { ...project, id: "q" }
  const { workspace } = await setup(async ({ query, variables }) => {
    sent.push(variables)
    if (query === QUERIES.create) return reply({ issueCreate: { success: true, issue: { ...assigned, id: "new" } } })
    const input = variables.input as { projectId?: string; projectMilestoneId: string | null }
    const issue = { ...raw, project: { id: input.projectId ?? "p" }, projectMilestone: input.projectMilestoneId ? { id: "m" } : null }
    return reply({ issueUpdate: { success: true, issue } })
  }, [project, other], [milestone, { ...milestone, id: "other", projectId: "q" }])
  expect(workspace.milestonesFor("p")).toEqual([milestone])
  const task = { teamId: "t", title: "New", projectMilestoneId: "m" }
  expect(await workspace.createIssue(task)).toBeNull()
  expect(await workspace.createIssue({ ...task, projectId: "q" })).toBeNull()
  expect(await workspace.update(old.id, { projectMilestoneId: "other" })).toBeNull()
  expect(await workspace.createIssue({ ...task, projectId: "p" })).toMatchObject({ projectMilestoneId: "m" })
  await workspace.update(old.id, { projectMilestoneId: null })
  expect(workspace.issue(old.id)?.projectMilestoneId).toBeNull()
  await workspace.update(old.id, { projectMilestoneId: "m" })
  expect(workspace.issue(old.id)?.projectMilestoneId).toBe("m")
  const pending = workspace.update(old.id, { projectId: "q" })
  expect(workspace.issue(old.id)).toMatchObject({ projectId: "q", projectMilestoneId: null })
  await pending
  expect(sent).toEqual([
    { input: { ...task, projectId: "p" } },
    { id: old.id, input: { projectMilestoneId: null } },
    { id: old.id, input: { projectMilestoneId: "m" } },
    { id: old.id, input: { projectId: "q", projectMilestoneId: null } },
  ])
})

test("validates the team and title, saves the new task and keeps the previous sync cursor", async () => {
  const sent: Record<string, unknown>[] = []
  const { workspace, saved, refresh } = await setup(async ({ query, variables }) => {
    sent.push(variables)
    if (query === QUERIES.create) return reply({ issueCreate: { success: true, issue: created } })
    return reply({ issues: page([]) })
  })
  expect(workspace.issues()).toEqual([old])
  expect(await workspace.createIssue({ teamId: "hidden", title: "New" })).toBeNull()
  expect(await workspace.createIssue({ teamId: "t", title: " " })).toBeNull()
  await workspace.createIssue({ teamId: "t", title: " New  " })
  expect(sent).toEqual([{ input: { teamId: "t", title: "New" } }])
  expect(workspace.issues().map((issue) => issue.id)).toEqual(["old", "new"])
  expect(await saved()).toEqual(["old", "new"])
  await refresh()
  expect(sent[1]).toMatchObject({ filter: { updatedAt: { gte: old.updatedAt } } })
})

test("failed creates and deletes leave the list intact and report errors", async () => {
  const { workspace, errors } = await setup(async () => ({ status: 0, error: "offline" }))
  expect(await workspace.createIssue({ teamId: "t", title: "New" })).toBeNull()
  expect(await workspace.deleteIssue(old.id)).toBe(false)
  expect(workspace.isDeleting(old.id)).toBe(false)
  expect(workspace.issues()).toEqual([old])
  expect(errors).toEqual(["toast.createFailed", "toast.deleteFailed"])
})

test("late full sync and detail responses cannot undo a create or delete", async () => {
  const reading = Promise.withResolvers<void>()
  const { workspace, saved, refresh } = await setup(async ({ query }) => {
    if (query === QUERIES.create) return reply({ issueCreate: { success: true, issue: created } })
    if (query === QUERIES.delete) return reply({ issueDelete: { success: true } })
    await reading.promise
    const empty = page([])
    return reply({
      viewer,
      organization: {},
      teams: page([{ id: "t" }]),
      workflowStates: empty,
      issueLabels: empty,
      users: empty,
      projects: empty,
      projectMilestones: empty,
      issues: page([raw]),
      issue: raw,
    })
  })
  const syncing = refresh(true)
  const loading = workspace.details(old.id)
  await workspace.createIssue({ teamId: "t", title: "New" })
  const deleting = workspace.deleteIssue(old.id)
  expect(await workspace.deleteIssue(old.id)).toBe(false)
  expect(await workspace.update(old.id, { priority: 1 })).toBeNull()
  expect(await deleting).toBe(true)
  expect(workspace.issue(old.id)).toBeUndefined()
  reading.resolve()
  await Promise.all([syncing, loading])
  expect(workspace.syncError()).toBeNull()
  expect(workspace.issues().map((issue) => issue.id)).toEqual(["new"])
  expect(await saved()).toEqual(["new"])
})
