import { apiUrlFrom, createLinear, LinearError } from "./linear"
import type {
  Catalog,
  FailureKind,
  Issue,
  IssuePatch,
  Label,
  Milestone,
  MilestonePatch,
  NewIssue,
  NewMilestone,
  NewProject,
  Project,
  ProjectPatch,
  State,
  Team,
  User,
  Viewer,
} from "./linear"
import { parseDay } from "./tasks"

const API_KEY = "api-key"
const CACHE_FILE = "workspace.json"
const CACHE_VERSION = 1
const SECOND = 1000
/** Nothing asks Linear again within this time, however often the window gets focus. */
const MIN_REFRESH = 15 * SECOND
/** How often everything is read again, which also finds what a list of changes cannot tell. */
const FULL_SYNC_EVERY = 30 * 60 * SECOND
const RATE_LIMIT_PAUSE = 5 * 60 * SECOND

export type Status =
  | { readonly tag: "starting" }
  | { readonly tag: "disconnected"; readonly error: string }
  | { readonly tag: "connecting" }
  | { readonly tag: "connected"; readonly viewer: Viewer }

export interface SyncError {
  readonly kind: FailureKind
  readonly message: string
}

interface Cache {
  readonly version: number
  readonly catalog: Catalog
  readonly issues: readonly Issue[]
  readonly since?: string
  readonly complete: boolean
  readonly syncedAt: number
  readonly fullAt: number
}

const byId = <T extends { readonly id: string }>(items: readonly T[]) => new Map(items.map((item) => [item.id, item]))
const keepChanges = <T>(next: Map<string, T>, current: Map<string, T>, changes: Set<string>) => {
  for (const id of changes) {
    const item = current.get(id)
    if (item) next.set(id, item)
    else next.delete(id)
  }
}
const latest = (issues: readonly Issue[], since = "") => {
  for (const issue of issues) if (issue.updatedAt > since) since = issue.updatedAt
  return since
}
const EMPTY: Omit<Catalog, "viewer"> = { teams: [], states: [], labels: [], users: [], projects: [], milestones: [] }

export interface WorkspaceDeps {
  /** Saved for every window. Set exactly while there is an API key. */
  readonly connection: StoreValue<Viewer | null>
  readonly hiddenTeams: StoreValue<string[]>
  readonly links: StoreValue<Record<string, string>>
}

// The Linear workspace: the API key, a copy of its tasks that is there before Linear answers, and changes to them,
// which show right away and go back when Linear refuses them.
export function createWorkspace(ctx: WindowContext, deps: WorkspaceDeps) {
  const App = ctx.GetService("App")
  const Http = ctx.GetService("Http")
  const I18n = ctx.GetService("I18n")
  const Secrets = ctx.GetService("Secrets")
  const System = ctx.GetService("System")
  const Toast = ctx.GetService("Toast")

  const changed = ctx.CreateSignal<[]>()
  let status: Status = { tag: "starting" }
  let key: string | null = null
  /** The keyring did not take the key, so it lasts until the app closes. */
  let isTemporary = false
  /** Goes up when the account changes, so answers for the one before are dropped. */
  let epoch = 0

  let catalog: Omit<Catalog, "viewer"> = EMPTY
  let teams = new Map<string, Team>()
  let states = new Map<string, State>()
  let labels = new Map<string, Label>()
  let users = new Map<string, User>()
  let projects = new Map<string, Project>()
  let milestones = new Map<string, Milestone>()
  let issues = new Map<string, Issue>()
  // Only a sync advances this cursor. A new task could otherwise skip other changes since the last sync.
  let since = ""
  let isComplete = true
  let syncedAt = 0
  let fullAt = 0

  let isSyncing = false
  let isFullQueued = false
  let syncError: SyncError | null = null
  let pausedUntil = 0

  /** Changes Linear has not answered yet, oldest first. */
  let pending: { readonly id: string; readonly patch: IssuePatch }[] = []
  const queues = new Map<string, Promise<unknown>>()
  const deleting = new Set<string>()
  /** Tasks created or deleted after the current read began. */
  const changedDuringSync = new Set<string>()
  const projectsChangedDuringSync = new Set<string>()
  const busyProjects = new Set<string>()
  /** Old task responses can still refer to a project moved to the trash. */
  const deletedProjects = new Set<string>()
  const milestonesChangedDuringSync = new Set<string>()
  const busyMilestones = new Set<string>()
  const deletedMilestones = new Set<string>()
  let shown: readonly Issue[] | null = null

  const fire = () => {
    shown = null
    changed.Fire()
  }

  const apiUrl = apiUrlFrom(ctx.options.apiUrl)
  const clientFor = (getKey: () => Promise<string | null>) =>
    createLinear(async (body) => {
      const authorization = await getKey()
      if (!authorization) throw new LinearError("auth", I18n.T("error.noKey"))
      return Http.FetchAsync({ url: apiUrl, method: "POST", headers: { authorization }, json: body })
    })
  const linear = clientFor(async () => (key ??= await Secrets.GetAsync(API_KEY)))

  const setCatalog = (next: Omit<Catalog, "viewer">) => {
    catalog = next
    teams = byId(next.teams)
    states = byId(next.states)
    labels = byId(next.labels)
    users = byId(next.users)
    projects = byId(next.projects)
    milestones = byId(next.milestones)
  }

  const clear = () => {
    epoch++
    key = null
    isTemporary = false
    setCatalog(EMPTY)
    issues = new Map()
    since = ""
    queues.clear()
    deleting.clear()
    changedDuringSync.clear()
    projectsChangedDuringSync.clear()
    busyProjects.clear()
    deletedProjects.clear()
    milestonesChangedDuringSync.clear()
    busyMilestones.clear()
    deletedMilestones.clear()
    isComplete = true
    syncedAt = fullAt = pausedUntil = 0
    syncError = null
    isFullQueued = false
    pending = []
  }

  const withoutDeleted = (issue: Issue): Issue => {
    if (issue.projectId && deletedProjects.has(issue.projectId))
      return { ...issue, projectId: null, projectMilestoneId: null }
    if (issue.projectMilestoneId && deletedMilestones.has(issue.projectMilestoneId))
      return { ...issue, projectMilestoneId: null }
    return issue
  }

  // An answer that was on its way while the task changed is older than what is here.
  const newest = (incoming: Issue) => {
    const known = issues.get(incoming.id)
    return known && known.updatedAt > incoming.updatedAt ? known : withoutDeleted(incoming)
  }

  let saving: TaskHandle | null = null
  const save = () => {
    if (saving) task.cancel(saving)
    saving = task.delay(1, async () => {
      saving = null
      if (status.tag !== "connected" || fullAt === 0) return
      const cache: Cache = {
        version: CACHE_VERSION,
        catalog: { ...catalog, viewer: status.viewer },
        issues: [...issues.values()],
        since,
        complete: isComplete,
        syncedAt,
        fullAt,
      }
      await App.WriteDataFileAsync(CACHE_FILE, JSON.stringify(cache))
    })
  }

  const readCache = async (viewer: Viewer) => {
    const text = await App.ReadDataFileAsync(CACHE_FILE)
    if (!text) return
    try {
      const cache: Cache = JSON.parse(text)
      if (cache.version !== CACHE_VERSION || cache.catalog.viewer.organizationId !== viewer.organizationId) return
      // Keep older copies usable while the first milestone sync is running.
      setCatalog({ ...cache.catalog, milestones: cache.catalog.milestones ?? [] })
      const cachedIssues = cache.catalog.milestones
        ? cache.issues
        : cache.issues.map((issue) => ({ ...issue, projectMilestoneId: null }))
      issues = byId(cachedIssues)
      since = cache.since ?? latest(cache.issues)
      isComplete = cache.complete
      syncedAt = cache.syncedAt
      fullAt = cache.catalog.milestones ? cache.fullAt : 0
    } catch (error) {
      console.warn("The saved Linear tasks could not be read and will be loaded again.", String(error))
    }
  }

  const readAll = async () => {
    const at = epoch
    const [everything, result] = await Promise.all([
      linear.catalog(),
      linear.issues({ hiddenTeams: deps.hiddenTeams.Get() }),
    ])
    if (at !== epoch) return
    const nextProjects = byId(everything.projects)
    const nextMilestones = byId(everything.milestones)
    keepChanges(nextProjects, projects, projectsChangedDuringSync)
    keepChanges(nextMilestones, milestones, milestonesChangedDuringSync)
    setCatalog({
      ...everything,
      projects: [...nextProjects.values()],
      milestones: [...nextMilestones.values()].filter(
        (item) => nextProjects.has(item.projectId) && !deletedMilestones.has(item.id),
      ),
    })
    // A project may have been restored in Linear since its deletion.
    for (const id of deletedProjects) if (projects.has(id)) deletedProjects.delete(id)
    since = latest(result.issues)
    const next = byId(result.issues.map(newest))
    keepChanges(next, issues, changedDuringSync)
    issues = next
    isComplete = result.complete
    fullAt = System.Now()
  }

  const readChanges = async () => {
    const at = epoch
    const result = await linear.issues({ hiddenTeams: deps.hiddenTeams.Get(), since })
    if (at !== epoch) return
    since = latest(result.issues, since)
    for (const id of result.gone) if (!changedDuringSync.has(id)) issues.delete(id)
    for (const issue of result.issues) if (!changedDuringSync.has(issue.id)) issues.set(issue.id, newest(issue))
    // Something new in the workspace, such as a project made a minute ago.
    const isUnknown = (issue: Issue) =>
      !states.has(issue.stateId) ||
      !teams.has(issue.teamId) ||
      (issue.projectId !== null && !projects.has(issue.projectId)) ||
      (issue.projectMilestoneId !== null &&
        !milestones.has(issue.projectMilestoneId) &&
        !deletedMilestones.has(issue.projectMilestoneId)) ||
      issue.labelIds.some((id) => !labels.has(id))
    if (result.issues.some(isUnknown) && System.Now() - fullAt > 60 * SECOND) isFullQueued = true
  }

  const sync = async (full: boolean) => {
    if (status.tag !== "connected") return
    if (isSyncing) {
      isFullQueued ||= full
      return
    }
    isSyncing = true
    fire()
    let isFull = full
    while (true) {
      const at = epoch
      changedDuringSync.clear()
      projectsChangedDuringSync.clear()
      milestonesChangedDuringSync.clear()
      try {
        await (isFull || fullAt === 0 || issues.size === 0 || !since ? readAll() : readChanges())
        if (at === epoch) {
          syncedAt = System.Now()
          syncError = null
          save()
        }
      } catch (error) {
        if (at === epoch) {
          const kind = error instanceof LinearError ? error.kind : "api"
          syncError = { kind, message: error instanceof Error ? error.message : String(error) }
          if (kind === "rate-limit") pausedUntil = System.Now() + RATE_LIMIT_PAUSE
          isFullQueued = false
        }
      }
      if (!isFullQueued) break
      isFullQueued = false
      isFull = true
    }
    isSyncing = false
    fire()
  }

  /** Catches up with Linear unless that just happened. */
  const refresh = () => {
    const now = System.Now()
    if (now - syncedAt < MIN_REFRESH || now < pausedUntil) return
    void sync(now - fullAt > FULL_SYNC_EVERY)
  }

  const start = async () => {
    const viewer = deps.connection.Get()
    if (!viewer) {
      status = { tag: "disconnected", error: "" }
      fire()
      return
    }
    const at = epoch
    await readCache(viewer)
    if (at !== epoch) return
    status = { tag: "connected", viewer }
    fire()
    // Older copies did not include milestones, project summaries or team pagination.
    if (!fullAt || catalog.projects.some((project) => project.teamsComplete === undefined)) void sync(true)
    else refresh()
  }

  const connect = async (text: string) => {
    const candidate = text.trim()
    if (!candidate || status.tag === "connecting") return false
    clear()
    const at = epoch
    status = { tag: "connecting" }
    fire()
    try {
      const viewer = await clientFor(async () => candidate).viewer()
      const isSaved = Secrets.Available() && (await Secrets.SetAsync(API_KEY, candidate))
      if (at !== epoch) return false
      key = candidate
      isTemporary = !isSaved
      status = { tag: "connected", viewer }
      deps.connection.Set(viewer)
    } catch (error) {
      if (at !== epoch) return false
      status = { tag: "disconnected", error: error instanceof Error ? error.message : String(error) }
      fire()
      return false
    }
    fire()
    void sync(true)
    return true
  }

  const disconnect = async () => {
    clear()
    status = { tag: "disconnected", error: "" }
    deps.connection.Set(null)
    fire()
    await Promise.all([Secrets.DeleteAsync(API_KEY), App.DeleteDataFileAsync(CACHE_FILE)])
  }

  // Another window connected or disconnected.
  deps.connection.Changed.Connect((viewer) => {
    if (viewer === null) {
      if (status.tag !== "connected") return
      clear()
      status = { tag: "disconnected", error: "" }
      fire()
    } else if (status.tag === "disconnected") task.spawn(start)
  })

  let teamsChanged: TaskHandle | null = null
  deps.hiddenTeams.Changed.Connect(() => {
    fire()
    // Several switches in a row make one request.
    if (teamsChanged) task.cancel(teamsChanged)
    teamsChanged = task.delay(1, () => {
      teamsChanged = null
      void sync(true)
    })
  })

  const applied = (issue: Issue): Issue => {
    let result = issue
    for (const change of pending) {
      if (change.id !== issue.id) continue
      const { description: _, ...fields } = change.patch
      result = { ...result, ...fields }
    }
    return withoutDeleted(result)
  }

  const validAssignment = (projectId: string | null | undefined, milestoneId: string | null | undefined) =>
    milestoneId == null || (!!projectId && milestones.get(milestoneId)?.projectId === projectId)

  /** Saves a change. Resolves with the description Linear stored, or null when it refused. */
  const update = (id: string, patch: IssuePatch): Promise<string | null> => {
    const issue = issues.get(id)
    if (!issue || deleting.has(id) || (patch.projectId && deletedProjects.has(patch.projectId)))
      return Promise.resolve(null)
    const currentProject = applied(issue).projectId
    const projectId = patch.projectId === undefined ? currentProject : patch.projectId
    if (!validAssignment(projectId, patch.projectMilestoneId)) return Promise.resolve(null)
    if (projectId !== currentProject && patch.projectMilestoneId === undefined)
      patch = { ...patch, projectMilestoneId: null }
    const at = epoch
    const change = { id, patch }
    pending = [...pending, change]
    fire()
    const run = async () => {
      if (at !== epoch) return null
      let description: string | null = null
      try {
        // A queued project change may have failed, or its milestone may have been deleted.
        const target = patch.projectId === undefined ? issues.get(id)?.projectId : patch.projectId
        if (validAssignment(target, patch.projectMilestoneId)) {
          const result = await linear.update(id, patch)
          if (at === epoch) issues.set(id, withoutDeleted(result.issue))
          description = result.description
        }
      } catch (error) {
        if (at === epoch)
          Toast.Error(
            I18n.T("toast.failed", { task: issues.get(id)?.identifier ?? "" }),
            error instanceof Error ? error.message : String(error),
          )
      }
      pending = pending.filter((other) => other !== change)
      if (at === epoch) {
        fire()
        save()
      }
      return description
    }
    // One at a time for each task, so the last change is also the last one Linear gets.
    const turn = (queues.get(id) ?? Promise.resolve()).then(run)
    queues.set(id, turn)
    return turn
  }

  const visibleTeams = () => {
    const hidden = deps.hiddenTeams.Get()
    return catalog.teams.filter((team) => !hidden.includes(team.id))
  }

  const removeProject = (id: string) => {
    projects.delete(id)
    deletedProjects.add(id)
    for (const milestone of milestones.values()) {
      if (milestone.projectId === id) milestones.delete(milestone.id)
    }
    for (const issue of issues.values()) {
      if (issue.projectId === id) issues.set(issue.id, withoutDeleted(issue))
    }
    const links = Object.entries(deps.links.Get())
    const kept = links.filter(([, linked]) => linked !== id)
    if (kept.length !== links.length) deps.links.Set(Object.fromEntries(kept))
  }

  const changeProject = async (
    change:
      | { kind: "create"; input: NewProject }
      | { kind: "update"; id: string; input: ProjectPatch }
      | { kind: "delete"; id: string },
  ) => {
    const id = change.kind === "create" ? null : change.id
    if (status.tag !== "connected" || (id !== null && (!projects.has(id) || busyProjects.has(id)))) return null
    if (change.kind !== "delete") {
      const { name, teamIds } = change.input
      if (name !== undefined && !name.trim()) return null
      if (teamIds && (!teamIds.length || !teamIds.every((team) => teams.has(team)))) return null
      if (teamIds && id && !projects.get(id)?.teamsComplete) return null
    }
    const at = epoch
    if (id) {
      busyProjects.add(id)
      fire()
    }
    try {
      let project: Project
      if (change.kind === "delete") {
        project = projects.get(change.id)!
        await linear.deleteProject(change.id)
      } else {
        const name = change.input.name?.replace(/\s*\n\s*/g, " ").trim()
        project = change.kind === "create"
          ? await linear.createProject({ ...change.input, name: name! })
          : await linear.updateProject(change.id, { ...change.input, ...(name ? { name } : {}) })
      }
      if (at !== epoch) return null
      if (change.kind === "delete") removeProject(project.id)
      else projects.set(project.id, project)
      if (isSyncing) projectsChangedDuringSync.add(project.id)
      catalog = { ...catalog, projects: [...projects.values()], milestones: [...milestones.values()] }
      save()
      return project
    } catch (error) {
      if (at === epoch)
        Toast.Error(I18n.T(`project.${change.kind}Failed`), error instanceof Error ? error.message : String(error))
      return null
    } finally {
      if (at === epoch) {
        if (id) busyProjects.delete(id)
        fire()
      }
    }
  }

  const changeMilestone = async (
    change:
      | { kind: "create"; input: NewMilestone }
      | { kind: "update"; id: string; input: MilestonePatch }
      | { kind: "delete"; id: string },
  ) => {
    const current = change.kind === "create" ? undefined : milestones.get(change.id)
    const projectId = change.kind === "create" ? change.input.projectId : current?.projectId
    if (status.tag !== "connected" || !projectId || !projects.has(projectId) || busyProjects.has(projectId)) return null
    if (current && busyMilestones.has(current.id)) return null
    if (change.kind !== "delete") {
      const { name, targetDate, description } = change.input
      if (name !== undefined && !name.trim()) return null
      if (targetDate != null && parseDay(targetDate) !== targetDate) return null
      // Linear ignores empty descriptions on updates.
      if (current?.description && description !== undefined && !description.trim()) return null
    }
    const at = epoch
    if (current) {
      busyMilestones.add(current.id)
      fire()
    }
    try {
      let milestone: Milestone
      if (change.kind === "delete") {
        milestone = current!
        await linear.deleteMilestone(change.id)
      } else {
        const name = change.input.name?.replace(/\s*\n\s*/g, " ").trim()
        milestone = change.kind === "create"
          ? await linear.createMilestone({ ...change.input, name: name! })
          : await linear.updateMilestone(change.id, { ...change.input, ...(name ? { name } : {}) })
      }
      if (at !== epoch || !projects.has(milestone.projectId)) return null
      if (change.kind === "delete") {
        milestones.delete(milestone.id)
        deletedMilestones.add(milestone.id)
        for (const issue of issues.values()) {
          if (issue.projectMilestoneId === milestone.id) issues.set(issue.id, withoutDeleted(issue))
        }
      } else milestones.set(milestone.id, milestone)
      if (isSyncing) milestonesChangedDuringSync.add(milestone.id)
      catalog = { ...catalog, milestones: [...milestones.values()] }
      save()
      return milestone
    } catch (error) {
      if (at === epoch)
        Toast.Error(I18n.T(`milestone.${change.kind}Failed`), error instanceof Error ? error.message : String(error))
      return null
    } finally {
      if (at === epoch) {
        if (current) busyMilestones.delete(current.id)
        fire()
      }
    }
  }

  const createIssue = async (input: NewIssue) => {
    const title = input.title.replace(/\s*\n\s*/g, " ").trim()
    if (!title || !visibleTeams().some((team) => team.id === input.teamId)) return null
    if (!validAssignment(input.projectId, input.projectMilestoneId)) return null
    const at = epoch
    try {
      const issue = withoutDeleted(await linear.create({ ...input, title }))
      if (at !== epoch) return null
      issues.set(issue.id, issue)
      if (isSyncing) changedDuringSync.add(issue.id)
      fire()
      save()
      return issue
    } catch (error) {
      if (at === epoch) Toast.Error(I18n.T("toast.createFailed"), error instanceof Error ? error.message : String(error))
      return null
    }
  }

  const deleteIssue = async (id: string) => {
    const issue = issues.get(id)
    if (!issue || deleting.has(id)) return false
    const at = epoch
    deleting.add(id)
    fire()
    try {
      // Finish earlier edits before moving the task to Linear's trash.
      await queues.get(id)
      if (at !== epoch) return false
      await linear.delete(id)
      if (at !== epoch) return false
      issues.delete(id)
      queues.delete(id)
      if (isSyncing) changedDuringSync.add(id)
      save()
      return true
    } catch (error) {
      if (at === epoch)
        Toast.Error(
          I18n.T("toast.deleteFailed", { task: issue.identifier }),
          error instanceof Error ? error.message : String(error),
        )
      return false
    } finally {
      if (at === epoch) {
        deleting.delete(id)
        fire()
      }
    }
  }

  return {
    changed,
    start,
    connect,
    disconnect,
    refresh,
    sync: () => void sync(true),
    update,
    visibleTeams,
    createProject: (input: NewProject) => changeProject({ kind: "create", input }),
    updateProject: (id: string, input: ProjectPatch) => changeProject({ kind: "update", id, input }),
    deleteProject: async (id: string) => !!(await changeProject({ kind: "delete", id })),
    isProjectBusy: (id: string) => busyProjects.has(id),
    createMilestone: (input: NewMilestone) => changeMilestone({ kind: "create", input }),
    updateMilestone: (id: string, input: MilestonePatch) => changeMilestone({ kind: "update", id, input }),
    deleteMilestone: async (id: string) => !!(await changeMilestone({ kind: "delete", id })),
    isMilestoneBusy: (id: string) => busyMilestones.has(id),
    createIssue,
    deleteIssue,
    isDeleting: (id: string) => deleting.has(id),
    status: () => status,
    isTemporary: () => isTemporary,
    isSyncing: () => isSyncing,
    syncError: () => syncError,
    syncedAt: () => syncedAt,
    isComplete: () => isComplete,
    catalog: () => catalog,
    team: (id: string) => teams.get(id),
    state: (id: string) => states.get(id),
    label: (id: string) => labels.get(id),
    labels: () => labels as ReadonlyMap<string, Label>,
    teams: () => teams as ReadonlyMap<string, Team>,
    user: (id: string) => users.get(id),
    project: (id: string) => projects.get(id),
    milestone: (id: string) => milestones.get(id),
    milestonesFor: (projectId: string) =>
      catalog.milestones.filter((item) => item.projectId === projectId).sort((a, b) => a.sortOrder - b.sortOrder),
    issue: (id: string) => {
      const issue = issues.get(id)
      return issue && applied(issue)
    },
    /** Every task of the teams that are switched on, with changes that are still being saved. */
    issues(): readonly Issue[] {
      if (!shown) {
        const hidden = deps.hiddenTeams.Get()
        shown = [...issues.values()].filter((issue) => !hidden.includes(issue.teamId)).map(applied)
      }
      return shown
    },
    /** Reads a task again with its description, which the list does without. */
    async details(id: string) {
      const at = epoch
      const result = await linear.issue(id)
      if (at === epoch && issues.has(id)) {
        issues.set(id, newest(result.issue))
        fire()
      }
      return result.description
    },
  }
}

export type Workspace = ReturnType<typeof createWorkspace>
