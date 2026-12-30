import { apiUrlFrom, createLinear, LinearError } from "./linear"
import type { Catalog, FailureKind, Issue, IssuePatch, Label, Project, State, Team, User, Viewer } from "./linear"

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
  readonly complete: boolean
  readonly syncedAt: number
  readonly fullAt: number
}

const byId = <T extends { readonly id: string }>(items: readonly T[]) => new Map(items.map((item) => [item.id, item]))
const EMPTY: Omit<Catalog, "viewer"> = { teams: [], states: [], labels: [], users: [], projects: [] }

export interface WorkspaceDeps {
  /** Saved for every window. Set exactly while there is an API key. */
  readonly connection: StoreValue<Viewer | null>
  readonly hiddenTeams: StoreValue<string[]>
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
  let issues = new Map<string, Issue>()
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
  }

  const clear = () => {
    epoch++
    key = null
    isTemporary = false
    setCatalog(EMPTY)
    issues = new Map()
    isComplete = true
    syncedAt = fullAt = pausedUntil = 0
    syncError = null
    isFullQueued = false
    pending = []
  }

  // An answer that was on its way while the task changed is older than what is here.
  const newest = (incoming: Issue) => {
    const known = issues.get(incoming.id)
    return known && known.updatedAt > incoming.updatedAt ? known : incoming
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
      setCatalog(cache.catalog)
      issues = byId(cache.issues)
      isComplete = cache.complete
      syncedAt = cache.syncedAt
      fullAt = cache.fullAt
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
    setCatalog(everything)
    issues = byId(result.issues.map(newest))
    isComplete = result.complete
    fullAt = System.Now()
  }

  const readChanges = async () => {
    const at = epoch
    let since = ""
    for (const issue of issues.values()) if (issue.updatedAt > since) since = issue.updatedAt
    const result = await linear.issues({ hiddenTeams: deps.hiddenTeams.Get(), since })
    if (at !== epoch) return
    for (const id of result.gone) issues.delete(id)
    for (const issue of result.issues) issues.set(issue.id, newest(issue))
    // Something new in the workspace, such as a project made a minute ago.
    const isUnknown = (issue: Issue) =>
      !states.has(issue.stateId) ||
      !teams.has(issue.teamId) ||
      (issue.projectId !== null && !projects.has(issue.projectId)) ||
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
      try {
        await (isFull || fullAt === 0 || issues.size === 0 ? readAll() : readChanges())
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
    refresh()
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
    return result
  }

  /** Saves a change. Resolves with the description Linear stored, or null when it refused. */
  const update = (id: string, patch: IssuePatch): Promise<string | null> => {
    const at = epoch
    const change = { id, patch }
    pending = [...pending, change]
    fire()
    const run = async () => {
      let description: string | null = null
      try {
        const result = await linear.update(id, patch)
        if (at === epoch) issues.set(id, result.issue)
        description = result.description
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

  return {
    changed,
    start,
    connect,
    disconnect,
    refresh,
    sync: () => void sync(true),
    update,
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
      if (at === epoch) {
        issues.set(id, newest(result.issue))
        fire()
      }
      return result.description
    },
  }
}

export type Workspace = ReturnType<typeof createWorkspace>
