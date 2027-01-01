import ui from "@opencode/ui"
import { projectMark } from "./bits"
import { scopeKey, scopeLabel, sessionsKey } from "./navigation"
import type { Navigation, Section, TaskScope } from "./navigation"
import type { createPage } from "./page"
import type { RunningTask, Work } from "./work"
import type { Workspace } from "./workspace"

const ROW_HEIGHT = 28
const MILESTONE_HEIGHT = 42
const SECTION_HEIGHT = 6 * ROW_HEIGHT
const ROW_GAP = 3

const needsAttention = ({ status }: RunningTask) => status === "waiting-permission" || status === "waiting-question"
const rowKey = (item: TaskScope | RunningTask) => "issue" in item ? `session:${item.issue.id}` : scopeKey(item)

function byProject(tasks: RunningTask[]) {
  const groups = new Map<string, RunningTask[]>()
  for (const task of tasks) {
    const project = task.issue.projectId
    if (!project) continue
    const group = groups.get(project)
    if (group) group.push(task)
    else groups.set(project, [task])
  }
  return groups
}

/** Also used in Settings, where hidden rows remain available. */
export function visibilityButton(I18n: I18nService, navigation: Navigation, key: string, name: string) {
  const hidden = navigation.hidden.Get().includes(key)
  const label = I18n.T(hidden ? "sidebar.show" : "sidebar.hide", { name })
  return ui.iconButton({
    key: `visibility:${key}`,
    icon: hidden ? "outline-eye-slash" : "outline-eye",
    label,
    help: label,
    size: "small",
    variant: "ghost-muted",
    onPress: () => navigation.toggleHidden(key),
  })
}

export function createSidebar(
  ctx: WindowContext,
  workspace: Workspace,
  navigation: Navigation,
  page: ReturnType<typeof createPage>,
  work: Work,
) {
  const I18n = ctx.GetService("I18n")
  const { pinned, hidden, expanded } = navigation
  const open = (scope?: TaskScope) => {
    navigation.select(scope)
    page.open()
  }

  const sessionRow = (item: RunningTask) => {
    const { issue, status } = item
    const title = `${issue.identifier} ${issue.title}`
    const label = [I18n.T("work.open"), title, work.model(issue.id)?.name, I18n.T(`work.status.${status}`)]
      .filter(Boolean).join(" · ")
    return ui.row(
      {
        key: rowKey(item), role: "button", label, help: label,
        w: "full", h: ROW_HEIGHT, pl: 40, pr: 8, gap: 6, align: "center", radius: 6,
        hover: "surface-hover", focusable: true, onPress: () => work.open(issue.id),
      },
      [
        needsAttention(item)
          ? ui.icon("circle-exclamation", { size: 14, color: "status-warning" })
          : ui.loader({ size: 14 }),
        ui.text(title, { truncate: true, shrink: true, color: "text-weak" }),
      ],
    )
  }

  const row = (item: TaskScope, selected: boolean, show: boolean, sessions?: RunningTask[]) => {
    const key = scopeKey(item)
    const label = scopeLabel(item)
    const isPinned = pinned.Get().includes(key)
    const attention = !show && sessions?.find(needsAttention)
    const toggleLabel = I18n.T(show ? "sidebar.collapseSessions" : "sidebar.expandSessions", { name: label })
    const hint = attention ? `${toggleLabel} · ${I18n.T(`work.status.${attention.status}`)}` : toggleLabel
    return ui.row(
      {
        key: `open:${key}`,
        role: "button",
        label,
        help: label,
        w: "full",
        h: item.milestone ? MILESTONE_HEIGHT : ROW_HEIGHT,
        pl: sessions ? 0 : 26,
        pr: 4,
        gap: 6,
        align: "center",
        radius: 6,
        hover: "surface-hover",
        selected,
        focusable: true,
        hoverGroup: true,
        onPress: () => open(item),
      },
      [
        sessions && ui.iconButton({
          key: sessionsKey(key),
          icon: show ? "chevron-down" : "chevron-right",
          label: hint,
          help: hint,
          size: "small",
          variant: "ghost-muted",
          onPress: () => navigation.toggleSessions(key),
        }),
        projectMark(item.project),
        ui.col({ grow: 1, shrink: true, minW: 0 }, [
          ui.text(item.milestone?.name ?? item.project.name, {
            w: "full", truncate: true, color: selected ? "text-strong" : "text-weak",
          }),
          ...(item.milestone
            ? [ui.text(item.project.name, { w: "full", truncate: true, size: 11, color: "text-weaker" })]
            : []),
        ]),
        ...(attention ? [ui.icon("circle-exclamation", { size: 14, color: "status-warning", help: hint })] : []),
        ui.box({ revealOnHover: true }, [
          ui.iconButton({
            key: `sidebar-pin:${key}`,
            icon: isPinned ? "pin-on" : "pin",
            label: I18n.T(isPinned ? "group.unpin" : "group.pin", { name: label }),
            help: I18n.T(isPinned ? "group.unpin.help" : "group.pin.help"),
            size: "small",
            variant: "ghost-muted",
            pressed: isPinned,
            onPress: () => navigation.togglePin(key),
          }),
        ]),
        ui.box({ revealOnHover: true }, [visibilityButton(I18n, navigation, key, label)]),
      ],
    )
  }

  return (view: View) => {
    if (workspace.status().tag !== "connected") return null
    const scope = navigation.scope()
    const active = page.isOpen() ? (scope ? scopeKey(scope) : "tasks") : ""
    const sections = expanded.Get()
    const version = [
      workspace.changed.Version(), pinned.Version(), hidden.Version(), expanded.Version(), active,
      sections.includes("projects") ? work.version() : "",
    ].join(":")
    return view.Memo("sidebar", version, () => {
      const shown = new Set(sections)
      const section = (id: Section) => {
        const label = I18n.T(`settings.tab.${id}`)
        const show = shown.has(id)
        const header = ui.row(
          {
            key: `section:${id}`, role: "button",
            label: I18n.T(show ? "sidebar.collapse" : "sidebar.expand", { name: label }),
            w: "full", h: ROW_HEIGHT, px: 8, gap: 8, align: "center", radius: 6,
            hover: "surface-hover", focusable: true, onPress: () => navigation.toggleSection(id),
          },
          [
            ui.icon(show ? "chevron-down" : "chevron-right", { size: 16, color: "icon-weak" }),
            ui.text(label, { color: "text-weak" }),
          ],
        )
        if (!show) return [header]
        const items = navigation.items(id)
        if (!items.length) return [
          header,
          ui.box({ w: "full", pl: 22, h: ROW_HEIGHT }, [
            ui.text(I18n.T("sidebar.empty"), { color: "text-weaker", truncate: true }),
          ]),
        ]
        const height = id === "projects" ? ROW_HEIGHT : MILESTONE_HEIGHT
        const sessions = id === "projects" ? byProject(work.running()) : undefined
        // Keep children in the same fixed-height virtual list as their project.
        const rows: (TaskScope | RunningTask)[] = sessions?.size
          ? items.flatMap((item) => [
              item,
              ...(shown.has(sessionsKey(item.project.id)) ? sessions.get(item.project.id) ?? [] : []),
            ])
          : items
        return [
          header,
          ui.virtualList({
            key: `rows:${id}`,
            w: "full",
            h: Math.min(SECTION_HEIGHT, rows.length * height),
            count: rows.length,
            estimatedRowHeight: height,
            version,
            rowKey: (index) => rowKey(rows[index]!),
            renderRow: (index) => {
              const item = rows[index]!
              if ("issue" in item) return sessionRow(item)
              const key = scopeKey(item)
              return row(item, active === key, shown.has(sessionsKey(key)), sessions?.get(key))
            },
          }),
        ]
      }
      const selected = active === "tasks"
      return ui.col({ w: "full", gap: ROW_GAP, pb: ROW_GAP }, [
        page.sidebarRuler(),
        ui.row(
          {
            key: "open-tasks", role: "button", label: I18n.T("tasks.title"),
            w: "full", h: ROW_HEIGHT, px: 8, gap: 8, align: "center", radius: 6,
            hover: "surface-hover", selected, focusable: true, onPress: () => open(),
          },
          [
            ui.icon("checklist", { size: 16, color: selected ? "icon-base" : "icon-weak" }),
            ui.text(I18n.T("tasks.title"), { color: selected ? "text-strong" : "text-weak" }),
          ],
        ),
        ...section("projects"),
        ...section("milestones"),
      ])
    })
  }
}
