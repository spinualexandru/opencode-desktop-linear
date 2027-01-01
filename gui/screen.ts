import ui from "@opencode/ui"
import { problem } from "./bits"
import { createBoard } from "./board"
import { createDetail } from "./detail"
import { createFields } from "./fields"
import { createList } from "./list"
import type { TaskViewDeps } from "./list"
import { scopeLabel } from "./navigation"
import type { Navigation } from "./navigation"
import { createNewTask } from "./new-task"
import type { OpenCode } from "./opencode"
import { createPicker } from "./picker"
import type { Picker } from "./picker"
import { createSort } from "./sort"
import { groupIssues, isDone, projectActivity, sortIssues } from "./tasks"
import type { Group, SortRule } from "./tasks"
import type { Work } from "./work"
import type { Workspace } from "./workspace"

const DETAIL_WIDTH = 400
/** Below this an open task takes the place of the tasks. */
const WITH_DETAIL = 860
const MINUTE = 60 * 1000

export interface ScreenDeps {
  readonly workspace: Workspace
  readonly openCode: OpenCode
  readonly work: Work
  readonly picker: Picker
  readonly links: StoreValue<Record<string, string>>
  readonly activity: StoreValue<Record<string, number>>
  readonly openSettings: () => void
  readonly navigation: Navigation
}

const toggled = (items: readonly string[], item: string) =>
  items.includes(item) ? items.filter((other) => other !== item) : [...items, item]

/** "Just now", or how long ago in the largest unit that fits. */
export function timeAgo(I18n: I18nService, time: number, now: number) {
  const minutes = Math.floor((now - time) / MINUTE)
  if (minutes < 1) return I18n.T("time.now")
  if (minutes < 60) return I18n.RelativeTime(-minutes, "minute")
  if (minutes < 24 * 60) return I18n.RelativeTime(-Math.floor(minutes / 60), "hour")
  return I18n.RelativeTime(-Math.floor(minutes / (24 * 60)), "day")
}

// The Tasks page: a toolbar over the list or the board, and the open task beside them.
export function createScreen(ctx: WindowContext, deps: ScreenDeps) {
  const I18n = ctx.GetService("I18n")
  const Menu = ctx.GetService("Menu")
  const Store = ctx.GetService("Store")
  const System = ctx.GetService("System")
  const { workspace, openCode, work, links, activity, navigation } = deps

  const mode = Store.Value<"list" | "board">("view", "list")
  const rules = Store.Value<SortRule[]>("sort", [])
  const { pinned } = navigation
  const collapsed = Store.Value<string[]>("collapsed", [])
  const onlyMine = Store.Value("only-mine", false)
  const showDone = Store.Value("show-done", true)

  const filter = ctx.CreateEditor()
  const sort = createSort(ctx, rules)
  const fields = createFields(ctx, workspace, deps.picker)
  const detail = createDetail(ctx, { workspace, fields, work })
  const newTask = createNewTask(ctx, workspace, detail.open)

  // Open the chosen group without changing the saved folds in all Tasks.
  let scopedCollapsed = false
  const foldChanged = ctx.CreateSignal<[]>()
  navigation.changed.Connect(() => {
    scopedCollapsed = false
    detail.close()
  })

  const viewDeps: TaskViewDeps = {
    workspace,
    fields,
    work,
    open: detail.open,
    isPinned: (group) => pinned.Get().includes(group),
    togglePin: navigation.togglePin,
    isCollapsed: (group) => navigation.scope() ? scopedCollapsed : collapsed.Get().includes(group),
    toggleCollapsed: (group) => {
      if (!navigation.scope()) return collapsed.Set(toggled(collapsed.Get(), group))
      scopedCollapsed = !scopedCollapsed
      foldChanged.Fire()
    },
    linked: (group) =>
      openCode
        .projects()
        .filter((project) => links.Get()[project.key] === group)
        .map((project) => project.name),
  }
  const list = createList(ctx, viewDeps)
  const board = createBoard(ctx, viewDeps)

  const dataVersion = () =>
    [
      workspace.changed.Version(),
      openCode.changed.Version(),
      links.Version(),
      activity.Version(),
      rules.Version(),
      pinned.Version(),
      collapsed.Version(),
      navigation.changed.Version(),
      foldChanged.Version(),
      onlyMine.Version(),
      showDone.Version(),
      work.version(),
      filter.Text(),
    ].join(":")

  let cached: { readonly version: string; readonly groups: readonly Group[] } | null = null
  const groupsAt = (version: string) => {
    if (cached?.version === version) return cached.groups
    const status = workspace.status()
    const me = status.tag === "connected" ? status.viewer.id : ""
    const text = filter.Text().trim().toLowerCase()
    const all = workspace.issues()
    const scope = navigation.scope()
    const visible = all.filter(
      (issue) =>
        (!scope || issue.projectId === scope.project.id) &&
        (!scope?.milestone || issue.projectMilestoneId === scope.milestone.id) &&
        (!onlyMine.Get() || issue.assigneeId === me) &&
        (showDone.Get() || !isDone(workspace.state(issue.stateId))) &&
        (!text || issue.title.toLowerCase().includes(text) || issue.identifier.toLowerCase().includes(text)),
    )
    // Activity counts every task, so a filter does not move the projects.
    const scores = projectActivity(all, links.Get(), activity.Get(), me, System.Now())
    const groups = groupIssues(sortIssues(visible, sort.current(), workspace, scores), pinned.Get())
    cached = { version, groups }
    return groups
  }

  const openFilters = async () => {
    const picked = await Menu.OpenAsync({
      anchorKey: "filters",
      label: I18n.T("filter.title"),
      items: [
        { id: "mine", title: I18n.T("filter.mine"), checked: onlyMine.Get() },
        { id: "done", title: I18n.T("filter.done"), checked: showDone.Get() },
      ],
    })
    if (picked === "mine") onlyMine.Set(!onlyMine.Get())
    if (picked === "done") showDone.Set(!showDone.Get())
  }

  const renderToolbar = (view: View) => {
    const syncing = workspace.isSyncing()
    const hasTeams = workspace.visibleTeams().length > 0
    const scope = navigation.scope()
    return ui.row({ key: "toolbar", w: "full", px: 12, py: 8, gap: 6, align: "center", wrap: true }, [
      ...(scope
        ? [
            ui.row(
              {
                key: "clear-scope",
                role: "button",
                label: I18n.T("filter.clearScope", { name: scopeLabel(scope) }),
                help: I18n.T("filter.clearScope", { name: scopeLabel(scope) }),
                h: 28, maxW: 220, gap: 6, px: 8, radius: 6, align: "center",
                fill: "surface-1", hover: "surface-hover", focusable: true,
                onPress: () => navigation.select(),
              },
              [
                ui.text(scopeLabel(scope), { truncate: true, shrink: true, color: "text-strong" }),
                ui.icon("close-small", { size: 14, color: "icon-weak" }),
              ],
            ),
          ]
        : []),
      ui.field({
        key: "search",
        editor: filter,
        icon: "magnifying-glass",
        placeholder: I18n.T("toolbar.search"),
        label: I18n.T("toolbar.search"),
        clearable: true,
        w: 220,
      }),
      ui.button({
        key: "filters",
        text: I18n.T(onlyMine.Get() ? "filter.mine" : "filter.title"),
        icon: "sliders",
        variant: "ghost",
        pressed: onlyMine.Get() || !showDone.Get(),
        menuTrigger: true,
        onPress: view.Handler(() => void openFilters()),
      }),
      ui.button({
        key: "sort",
        text: I18n.T("toolbar.sort", { fields: sort.summary() }),
        icon: "chevron-grabber-vertical",
        variant: "ghost",
        onPress: view.Handler(() => sort.toggle("sort")),
      }),
      ui.spacer(),
      ui.button({
        key: "new-task",
        text: I18n.T("new.title"),
        icon: "plus-small",
        disabled: !hasTeams,
        ...(!hasTeams ? { help: I18n.T("new.noTeams") } : {}),
        onPress: view.Handler(() => newTask(navigation.scope())),
      }),
      ui.iconButton({
        key: "sync",
        icon: "refresh",
        label: I18n.T("toolbar.sync"),
        help: syncing
          ? I18n.T("sync.running")
          : I18n.T("toolbar.synced", { time: timeAgo(I18n, workspace.syncedAt(), System.Now()) }),
        variant: "ghost-muted",
        disabled: syncing,
        onPress: view.Handler(workspace.sync),
      }),
      ui.segmented({
        key: "mode",
        label: I18n.T("toolbar.view"),
        value: mode.Get(),
        showLabels: true,
        items: [
          { id: "list", icon: "bullet-list", label: I18n.T("view.list") },
          { id: "board", icon: "board", label: I18n.T("view.board") },
        ],
        onChange: view.Handler((event) => mode.Set(event.value === "board" ? "board" : "list")),
      }),
    ])
  }

  const renderEmpty = () => {
    const isFirstLoad = workspace.issues().length === 0 && workspace.isSyncing()
    return ui.col({ w: "full", h: "full", center: true, gap: 10 }, [
      ...(isFirstLoad ? [ui.loader({ size: 18 })] : []),
      ui.text(
        I18n.T(isFirstLoad ? "tasks.loading" : workspace.issues().length === 0 ? "tasks.none" : "tasks.noMatch"),
        { color: "text-weaker" },
      ),
    ])
  }

  const renderError = () => {
    const error = workspace.syncError()
    if (!error) return []
    return [
      ui.box({ w: "full", px: 12, pb: 8 }, [
        problem(
          error.message,
          error.kind === "auth"
            ? ui.button({ key: "fix", text: I18n.T("action.settings"), size: "small", onPress: deps.openSettings })
            : ui.button({ key: "again", text: I18n.T("action.retry"), size: "small", onPress: workspace.sync }),
        ),
      ]),
    ]
  }

  return {
    render(view: View, width: number) {
      const version = dataVersion()
      const isBoard = mode.Get() === "board"
      const memo = [version, width, mode.Version(), filter.Version(), detail.version(), board.version()].join(":")

      return view.Memo("tasks", memo, () => {
        const groups = groupsAt(version)
        const task = detail.id() === null ? null : detail.render()
        const isBeside = task !== null && width >= WITH_DETAIL
        const props = {
          groups,
          version,
          width: isBeside ? width - DETAIL_WIDTH : width,
          selected: detail.id(),
        }

        return ui.row({ w: "full", h: "full", align: "stretch" }, [
          ...(task && !isBeside
            ? []
            : [
                ui.col({ key: "tasks-main", grow: 1, shrink: true, minW: 0, h: "full" }, [
                  renderToolbar(view),
                  ...renderError(),
                  ui.box({ w: "full", grow: 1, minH: 0, shrink: true }, [
                    groups.length === 0 ? renderEmpty() : isBoard ? board.render(props) : list(props),
                  ]),
                ]),
              ]),
          ...(task
            ? [
                ui.frame(
                  {
                    key: "tasks-detail",
                    w: isBeside ? DETAIL_WIDTH : "full",
                    h: "full",
                    ...(isBeside ? { border: "border-weak" as const, borderSides: [0, 0, 0, 1] } : {}),
                  },
                  [task],
                ),
              ]
            : []),
        ])
      })
    },
  }
}
