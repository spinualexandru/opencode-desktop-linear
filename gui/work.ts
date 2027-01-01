import type { Issue } from "./linear"
import type { ModelPicker } from "./model-picker"
import { effortLabel, taskPrompt } from "./models"
import type { ModelChoice } from "./models"
import { ServerError } from "./opencode"
import type { OpenCode, OpenCodeProject } from "./opencode"
import type { Picker } from "./picker"
import { firstState } from "./tasks"
import type { Workspace } from "./workspace"

/** How long a session that was just sent its task counts as starting while the app has not heard from it. */
const START_SECONDS = 10

/** The session that works on a task. */
export interface Assignment {
  readonly server: string
  readonly sessionId: string
  /** None for a session started by hand, where the prompt box has the model. */
  readonly model: {
    readonly key: string
    readonly name: string
    readonly maker: string | null
    readonly effort: string | null
  } | null
  /**
   * The status the task has while the model works on it. It goes to Done when the model finishes, unless someone gave
   * it another status in the meantime. None once that happened.
   */
  readonly doneFrom?: string | null
}

interface RawMessage {
  readonly type: string
  readonly finish?: string
  readonly error?: unknown
  readonly time: { readonly completed?: number }
}

export type WorkStatus = "starting" | SessionStatus

export interface RunningTask {
  readonly issue: Issue
  readonly status: Exclude<WorkStatus, "idle" | "error">
}

const sessionStatus = (session: Session | null) => session?.status ?? (session?.busy ? "busy" : null)
const isActive = (status: WorkStatus | null) =>
  status === "starting" || status === "busy" || status === "waiting-permission" || status === "waiting-question"

export interface WorkDeps {
  readonly workspace: Workspace
  readonly openCode: OpenCode
  readonly picker: Picker
  readonly modelPicker: ModelPicker
  /** OpenCode project to Linear project. */
  readonly links: StoreValue<Record<string, string>>
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

// Work on tasks in OpenCode: a session a person starts from a task, or one a model gets when a task is assigned to it.
export function createWork(ctx: WindowContext, deps: WorkDeps) {
  const Dialog = ctx.GetService("Dialog")
  const I18n = ctx.GetService("I18n")
  const Layout = ctx.GetService("Layout")
  const Menu = ctx.GetService("Menu")
  const Sessions = ctx.GetService("Sessions")
  const Store = ctx.GetService("Store")
  const Tabs = ctx.GetService("Tabs")
  const Toast = ctx.GetService("Toast")
  const { workspace, openCode, picker, modelPicker, links } = deps

  /** Task to session. */
  const assignments = Store.Value<Record<string, Assignment>>("sessions", {})
  const changed = ctx.CreateSignal<[]>()
  /** Task to the new session, or null until it can be opened. */
  const starting = new Map<string, string | null>()
  /** Drafts opened for a task, by tab. A draft has no session until its first message is sent. */
  const drafts = new Map<string, string>()
  /** The task a draft was just asked for, until its tab is there. */
  let opening: string | null = null
  /** The tabs there were at the last change. */
  let tabs: ReadonlySet<string> = new Set()

  const labelOf = (issue: Issue) => `${issue.identifier} ${issue.title}`
  const sessionPath = ({ sessionId }: Assignment) => `/api/session/${sessionId}`

  const assign = (issueId: string, assignment: Assignment | null) => {
    const { [issueId]: _, ...others } = assignments.Get()
    assignments.Set(assignment ? { ...others, [issueId]: assignment } : others)
  }

  const stopStarting = (issueId: string) => {
    if (starting.delete(issueId)) changed.Fire()
  }

  const assignedStatus = (issueId: string, assignment: Assignment) =>
    starting.get(issueId) === assignment.sessionId
      ? "starting"
      : sessionStatus(Sessions.Get(assignment.sessionId, assignment.server))

  const status = (issueId: string): WorkStatus | null => {
    if (starting.get(issueId) === null) return "starting"
    const assignment = assignments.Get()[issueId]
    return assignment ? assignedStatus(issueId, assignment) : null
  }

  const isRunning = (issueId: string) => isActive(status(issueId))

  /** Only sessions that can be opened, on tasks from enabled teams. */
  const running = () => {
    const assigned = assignments.Get()
    const tasks: RunningTask[] = []
    for (const issue of workspace.issues()) {
      const assignment = assigned[issue.id]
      if (!assignment) continue
      // While replacing a session, the previous assignment may still be on file.
      const now = assignedStatus(issue.id, assignment)
      if (isActive(now)) tasks.push({ issue, status: now })
    }
    return tasks
  }

  /** Takes a task to In Progress, unless it already is in a status of that kind. Tells the status it has then. */
  const moveToStarted = (issueId: string) => {
    const issue = workspace.issue(issueId)
    if (!issue) return null
    if (workspace.state(issue.stateId)?.type === "started") return issue.stateId
    const state = firstState(workspace.catalog().states, issue.teamId, "started")
    if (!state) return issue.stateId
    void workspace.update(issueId, { stateId: state.id })
    return state.id
  }

  const moveToDone = async (issueId: string) => {
    const assignment = assignments.Get()[issueId]
    const issue = workspace.issue(issueId)
    if (!assignment?.doneFrom || !issue) return
    // It ended its turn to wait for its subagents, and goes on when they are done.
    const isWaiting = Sessions.List({ server: assignment.server }).some(
      (session) => session.parentId === assignment.sessionId && session.busy,
    )
    if (isWaiting) return
    assign(issueId, { ...assignment, doneFrom: null })
    const state = firstState(workspace.catalog().states, issue.teamId, "completed")
    if (!state || issue.stateId !== assignment.doneFrom) return
    if ((await workspace.update(issueId, { stateId: state.id })) === null) {
      // Linear refused it, so it is still to be done.
      const now = assignments.Get()[issueId]
      if (now?.sessionId === assignment.sessionId) assign(issueId, assignment)
      return
    }
    Toast.Show({
      title: I18n.T("work.done", { task: issue.identifier, status: state.name }),
      description: I18n.T("work.done.by", { model: assignment.model?.name ?? "" }),
      variant: "success",
      actions: [{ label: I18n.T("work.open"), run: () => open(issueId) }],
    })
  }

  /** Finds the models that finished while the app was closed. */
  const catchUp = async () => {
    for (const [issueId, assignment] of Object.entries(assignments.Get())) {
      if (!assignment.doneFrom || isRunning(issueId) || !workspace.issue(issueId)) continue
      const { server, sessionId } = assignment
      try {
        const active = await openCode.request<{ readonly data: Record<string, unknown> }>(
          "GET",
          "/api/session/active",
          server,
        )
        if (!active || active.data[sessionId]) continue
        const path = `${sessionPath(assignment)}/message?order=desc&limit=10`
        const messages = await openCode.request<{ readonly data: readonly RawMessage[] }>("GET", path, server)
        const last = messages?.data.find((message) => message.type === "assistant" || message.type === "user")
        // One that was stopped or failed did not finish.
        if (last?.type === "assistant" && last.finish === "stop" && !last.error && last.time.completed)
          await moveToDone(issueId)
      } catch (error) {
        console.warn("A session could not be read. It is tried again later.", messageOf(error))
      }
    }
  }

  const describe = async (issue: Issue) => {
    const description = await workspace.details(issue.id)
    const latest = workspace.issue(issue.id) ?? issue
    return taskPrompt(latest, description, {
      project: (latest.projectId && workspace.project(latest.projectId)?.name) || null,
      priority: latest.priority === 0 ? null : I18n.T(`priority.${latest.priority}`),
      labels: latest.labelIds.flatMap((id) => workspace.label(id)?.name ?? []),
      dueDate: latest.dueDate,
    })
  }

  /** Goes on with the project a task is worked on in: the linked one, or the user's pick when that is not clear. */
  const withProject = (
    issue: Issue,
    anchor: string,
    run: (project: OpenCodeProject) => void,
    options: { readonly ask?: boolean } = {},
  ) => {
    const projects = openCode.projects()
    const isLinked = (project: OpenCodeProject) =>
      issue.projectId !== null && links.Get()[project.key] === issue.projectId
    const linked = projects.filter(isLinked)
    if (linked.length === 1 && !options.ask) {
      run(linked[0]!)
      return
    }
    const choices = (items: readonly OpenCodeProject[]) =>
      items.map((project) => ({
        id: project.key,
        label: project.name,
        ...(project.server ? { detail: project.server } : {}),
      }))
    const others = projects.filter((project) => !isLinked(project))
    picker.open({
      anchor,
      placeholder: I18n.T("pick.openCodeProject"),
      selected: [],
      sections: [
        ...(linked.length > 0 ? [{ title: I18n.T("work.linked"), choices: choices(linked) }] : []),
        { title: I18n.T(linked.length > 0 ? "work.others" : "work.projects"), choices: choices(others) },
      ].filter((section) => section.choices.length > 0),
      onPick: (key) => {
        const project = projects.find((item) => item.key === key)
        // The list closes after this, and what comes next can be a popover too.
        if (project) task.defer(() => run(project))
      },
    })
  }

  const interrupt = async (assignment: Assignment) => {
    await openCode.request("POST", `${sessionPath(assignment)}/interrupt`, assignment.server)
  }

  const start = async (issue: Issue, project: OpenCodeProject, { model, effort }: ModelChoice) => {
    const { id } = issue
    if (starting.has(id)) return
    const previous = assignments.Get()[id]
    const isReplacing = previous !== undefined && isRunning(id)
    if (isReplacing) {
      const isSure = await Dialog.ConfirmAsync({
        title: I18n.T("work.replace", { task: issue.identifier, model: model.name }),
        body: I18n.T("work.replace.body"),
        confirmLabel: I18n.T("work.replace.confirm"),
      })
      if (!isSure || starting.has(id)) return
    }
    starting.set(id, null)
    changed.Fire()
    const server = project.serverKey
    let created: string | null = null
    try {
      const text = await describe(issue)
      if (isReplacing) await interrupt(previous)
      const session = await openCode.request<{ readonly data: { readonly id: string } }>("POST", "/api/session", server, {
        body: {
          title: labelOf(issue),
          model: { id: model.id, providerID: model.providerId, ...(effort ? { variant: effort } : {}) },
          location: { directory: project.directory },
          metadata: { linear: { issue: id, identifier: issue.identifier } },
        },
      })
      if (!session) throw new Error(I18n.T("work.noSession"))
      created = session.data.id
      await openCode.request("POST", `/api/session/${created}/prompt`, server, { body: { text } })
      const { key, name, maker } = model
      starting.set(id, created)
      assign(id, {
        server,
        sessionId: created,
        model: { key, name, maker, effort },
        doneFrom: moveToStarted(id),
      })
      // Listed with the user's other sessions, without leaving the tasks.
      Tabs.Open({ server, sessionId: created, focus: false })
      Toast.Show({
        title: I18n.T("work.started", { task: issue.identifier, model: name }),
        variant: "success",
        actions: [{ label: I18n.T("work.open"), run: () => open(id) }],
      })
      // The app hears of the session's first step a moment later.
      task.delay(START_SECONDS, () => {
        if (starting.get(id) === created) stopStarting(id)
      })
      const current = sessionStatus(Sessions.Get(created, server))
      if (current && current !== "idle") stopStarting(id)
    } catch (error) {
      stopStarting(id)
      Toast.Error(I18n.T("work.failed", { task: issue.identifier }), messageOf(error))
      // A session that never got its task is of no use to anyone.
      if (created) await openCode.request("DELETE", `/api/session/${created}`, server).catch(() => undefined)
    }
  }

  const pickModel = (issue: Issue, anchor: string, project: OpenCodeProject) =>
    modelPicker.open({
      anchor,
      current: assignments.Get()[issue.id]?.model?.key ?? null,
      load: () => openCode.models(project),
      note: I18n.T("work.note", { project: project.name }),
      onNote: () => withProject(issue, anchor, (other) => pickModel(issue, anchor, other), { ask: true }),
      onPick: (choice) => void start(issue, project, choice),
    })

  const open = (issueId: string) => {
    const assignment = assignments.Get()[issueId]
    if (!assignment) return
    const { server, sessionId } = assignment
    task.spawn(async () => {
      try {
        await openCode.request("GET", sessionPath(assignment), server)
        Tabs.Open({ server, sessionId })
      } catch (error) {
        if (error instanceof ServerError && error.status === 404) {
          assign(issueId, null)
          Toast.Info(I18n.T("work.gone"))
        } else Toast.Error(I18n.T("work.openFailed"), messageOf(error))
      }
    })
  }

  /** Assigns a task to a model, or shows what can be done with one that is assigned. */
  const choose = async (issue: Issue, anchor: string) => {
    const assignment = assignments.Get()[issue.id]
    if (!assignment) {
      withProject(issue, anchor, (project) => pickModel(issue, anchor, project))
      return
    }
    const picked = await Menu.OpenAsync({
      anchorKey: anchor,
      label: I18n.T("field.model"),
      items: [
        { id: "open", title: I18n.T("work.open"), icon: "speech-bubble" },
        ...(isRunning(issue.id) ? [{ id: "stop", title: I18n.T("work.stop"), icon: "stop" as const }] : []),
        { id: "assign", title: I18n.T(assignment.model ? "work.reassign" : "work.assign"), icon: "models" },
        { id: "remove", title: I18n.T("work.remove"), icon: "close-small" },
      ],
    })
    if (picked === "open") open(issue.id)
    if (picked === "assign") withProject(issue, anchor, (project) => pickModel(issue, anchor, project))
    if (picked === "remove") assign(issue.id, null)
    if (picked === "stop")
      await interrupt(assignment).catch((error) =>
        Toast.Error(I18n.T("work.stopFailed", { task: issue.identifier }), messageOf(error)),
      )
  }

  /** Opens a new session's draft with the task typed in, for the user to change and send. */
  const draft = (issue: Issue, anchor: string) =>
    withProject(issue, anchor, (project) => {
      task.spawn(async () => {
        try {
          const prompt = await describe(issue)
          tabs = new Set(Tabs.List().map((tab) => tab.id))
          opening = issue.id
          Layout.OpenDraft({ serverKey: project.serverKey, directory: project.directory, prompt })
        } catch (error) {
          Toast.Error(I18n.T("work.failed", { task: issue.identifier }), messageOf(error))
        }
      })
    })

  // A draft tells nothing about the session it becomes: its tab goes, and the session's comes in the same change.
  Tabs.Changed.Connect(() => {
    if (opening === null && drafts.size === 0) return
    const now = Tabs.List()
    const added = now.filter((tab) => !tabs.has(tab.id))
    tabs = new Set(now.map((tab) => tab.id))
    const draftTab = added.find((tab) => tab.kind === "draft" && tab.active)
    if (opening !== null && draftTab) {
      drafts.set(draftTab.id, opening)
      opening = null
    }
    for (const [tabId, issueId] of drafts) {
      if (tabs.has(tabId)) continue
      drafts.delete(tabId)
      const session = added.find((tab) => tab.sessionId && tab.active)
      if (session?.sessionId) assign(issueId, { server: session.server, sessionId: session.sessionId, model: null })
    }
  })

  ctx
    .GetService("Server")
    .OnEvent<{ readonly sessionID: string }>("session.execution.succeeded", { server: "*" })
    .Connect(({ data }) => {
      const entry = Object.entries(assignments.Get()).find(([, { sessionId }]) => sessionId === data.sessionID)
      if (entry) void moveToDone(entry[0])
    })

  const seen = new Map<string, SessionStatus | null>()
  Sessions.Changed.Connect((session) => {
    const key = `${session.serverId}/${session.id}`
    const now = sessionStatus(session)
    if (seen.get(key) === now) return
    const entry = Object.entries(assignments.Get()).find(
      ([, { sessionId, server }]) => sessionId === session.id && server === session.serverId,
    )
    if (!entry) return
    seen.set(key, now)
    if (starting.get(entry[0]) === session.id && now && now !== "idle") starting.delete(entry[0])
    changed.Fire()
  })

  return {
    choose: (issue: Issue, anchor: string) => void choose(issue, anchor),
    draft,
    open,
    status,
    running,
    catchUp: () => void task.spawn(catchUp),
    version: () => `${changed.Version()}:${assignments.Version()}`,
    isAssigned: (issueId: string) => assignments.Get()[issueId] !== undefined,
    /** What works on a task: a model's name, its effort and who makes it. */
    model(issueId: string) {
      const assignment = assignments.Get()[issueId]
      if (!assignment) return null
      const { model } = assignment
      return {
        name: model?.name ?? I18n.T("work.session"),
        effort: model?.effort ? effortLabel(model.effort) : null,
        maker: model?.maker ?? null,
      }
    },
  }
}

export type Work = ReturnType<typeof createWork>
