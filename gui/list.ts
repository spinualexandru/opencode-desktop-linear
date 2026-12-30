import ui from "@opencode/ui"
import { avatar, labelChip, makerIcon, priorityIcon, projectMark, stateIcon } from "./bits"
import type { Fields } from "./fields"
import type { Issue } from "./linear"
import { isDone, NO_PROJECT } from "./tasks"
import type { Group } from "./tasks"
import type { Work } from "./work"
import type { Workspace } from "./workspace"

const ROW_HEIGHT = 36
const HEADER_HEIGHT = 40
const MAX_LABELS = 2
// Below these widths a row leaves out its labels, and then its dates.
const WITH_LABELS = 720
const WITH_DATES = 520

export interface TaskViewProps {
  readonly groups: readonly Group[]
  readonly width: number
  /** Changes with anything a row shows. */
  readonly version: string
  readonly selected: string | null
}

export interface TaskViewDeps {
  readonly workspace: Workspace
  readonly fields: Fields
  readonly work: Work
  readonly open: (id: string) => void
  readonly isPinned: (group: string) => boolean
  readonly togglePin: (group: string) => void
  readonly isCollapsed: (group: string) => boolean
  readonly toggleCollapsed: (group: string) => void
  /** The OpenCode projects linked to a Linear project. */
  readonly linked: (group: string) => readonly string[]
}

/** A project's name, with its fold and pin. The list and the board both start a group with it. */
export function groupHeader(ctx: WindowContext, deps: TaskViewDeps, group: Group) {
  const I18n = ctx.GetService("I18n")
  const { workspace } = deps
  const project = group.id === NO_PROJECT ? undefined : workspace.project(group.id)
  const name = project?.name ?? I18n.T("value.noProject")
  const isPinned = deps.isPinned(group.id)
  const isCollapsed = deps.isCollapsed(group.id)
  const open = group.issues.filter((issue) => !isDone(workspace.state(issue.stateId))).length
  const linked = deps.linked(group.id)

  return ui.row(
    {
      key: `group:${group.id}`,
      role: "button",
      label: name,
      w: "full",
      h: HEADER_HEIGHT - 8,
      px: 8,
      gap: 8,
      align: "center",
      radius: 6,
      fill: "surface-1",
      hover: "surface-hover",
      focusable: true,
      hoverGroup: true,
      onPress: () => deps.toggleCollapsed(group.id),
    },
    [
      ui.icon(isCollapsed ? "chevron-right" : "chevron-down", { size: 14, color: "icon-weak" }),
      projectMark(project),
      ui.text(name, { weight: "medium", color: "text-strong", truncate: true, shrink: true }),
      ui.text(I18n.Number(open), { size: 12, color: "text-weaker", help: I18n.T("group.open", { count: open }) }),
      ...(linked.length > 0
        ? [
            ui.row({ gap: 4, align: "center", shrink: true, help: I18n.T("group.linked") }, [
              ui.icon("folder", { size: 13, color: "icon-weaker" }),
              ui.text(linked.join(", "), { size: 12, color: "text-weaker", truncate: true, shrink: true }),
            ]),
          ]
        : []),
      ui.spacer(),
      ui.box({ ...(isPinned ? {} : { revealOnHover: true }) }, [
        ui.iconButton({
          key: `pin:${group.id}`,
          icon: isPinned ? "pin-on" : "pin",
          label: I18n.T(isPinned ? "group.unpin" : "group.pin", { name }),
          help: I18n.T(isPinned ? "group.unpin.help" : "group.pin.help"),
          size: "small",
          variant: "ghost-muted",
          pressed: isPinned,
          onPress: () => deps.togglePin(group.id),
        }),
      ]),
    ],
  )
}

/** A field of a task as an icon that opens its picker. */
export const fieldButton = (key: string, label: string, icon: UiNode, onPress: (key: string) => void) =>
  ui.box(
    {
      key,
      role: "button",
      label,
      help: label,
      w: 24,
      h: 24,
      center: true,
      radius: 5,
      hover: "surface-hover",
      focusable: true,
      onPress: () => onPress(key),
    },
    [icon],
  )

/**
 * What works on a task, which opens what can be done about it. One that nothing works on yet offers its models while
 * the pointer is on the task.
 */
export function workButton(ctx: WindowContext, work: Work, issue: Issue, key: string) {
  const I18n = ctx.GetService("I18n")
  const model = work.model(issue.id)
  const status = work.status(issue.id)
  const isWorking = status === "starting" || status === "busy"
  const needsUser = status === "waiting-permission" || status === "waiting-question" || status === "error"
  const button = fieldButton(
    key,
    model
      ? [model.name, model.effort, status && I18n.T(`work.status.${status}`)].filter(Boolean).join(" · ")
      : I18n.T(isWorking ? "work.status.starting" : "work.assign"),
    isWorking
      ? ui.loader({ size: 14 })
      : needsUser
        ? ui.icon("circle-exclamation", { size: 15, color: status === "error" ? "status-danger" : "status-warning" })
        : model && !model.maker
          ? ui.icon("speech-bubble", { size: 14, color: "icon-weak" })
          : makerIcon(model?.maker ?? null),
    (anchor) => work.choose(issue, anchor),
  )
  return model || isWorking ? button : ui.box({ revealOnHover: true }, [button])
}

export function createList(ctx: WindowContext, deps: TaskViewDeps) {
  const I18n = ctx.GetService("I18n")
  const { workspace, fields, work } = deps

  const row = (issue: Issue, width: number, isSelected: boolean) => {
    const state = workspace.state(issue.stateId)
    const user = issue.assigneeId ? workspace.user(issue.assigneeId) : undefined
    const labels = issue.labelIds.flatMap((id) => workspace.label(id) ?? [])
    const hasLabels = width >= WITH_LABELS
    const hasDates = width >= WITH_DATES

    return ui.row(
      {
        key: `task:${issue.id}`,
        role: "button",
        label: `${issue.identifier} ${issue.title}`,
        w: "full",
        h: ROW_HEIGHT,
        px: 6,
        gap: 4,
        align: "center",
        radius: 6,
        hover: "surface-hover",
        selected: isSelected,
        focusable: true,
        hoverGroup: true,
        onPress: () => deps.open(issue.id),
      },
      [
        fieldButton(
          `list-priority:${issue.id}`,
          fields.priorityText(issue.priority),
          priorityIcon(issue.priority),
          (key) => fields.priority(issue, key),
        ),
        ui.text(issue.identifier, { size: 12, color: "text-weaker", w: 64, noWrap: true, tabular: true }),
        fieldButton(`list-status:${issue.id}`, state?.name ?? "", stateIcon(state), (key) => fields.status(issue, key)),
        ui.text(issue.title, {
          color: isDone(state) ? "text-weak" : "text-strong",
          truncate: true,
          shrink: true,
          grow: 1,
        }),
        ...(hasLabels ? labels.slice(0, MAX_LABELS).map(labelChip) : []),
        ...(hasLabels && labels.length > MAX_LABELS
          ? [
              ui.text(`+${labels.length - MAX_LABELS}`, {
                size: 11,
                color: "text-weaker",
                help: I18n.List(labels.slice(MAX_LABELS).map((label) => label.name)),
              }),
            ]
          : []),
        ...(hasDates && issue.dueDate
          ? [
              ui.row({ h: 20, px: 6, gap: 4, align: "center", help: I18n.T("field.due") }, [
                ui.icon("calendar", { size: 12, color: "icon-weak" }),
                ui.text(I18n.Date(Date.parse(`${issue.dueDate}T12:00:00`), "monthDay"), {
                  size: 11,
                  color: "text-weak",
                  noWrap: true,
                }),
              ]),
            ]
          : []),
        workButton(ctx, work, issue, `list-work:${issue.id}`),
        fieldButton(
          `list-assignee:${issue.id}`,
          user?.name ?? I18n.T("value.unassigned"),
          avatar(user),
          (key) => fields.assignee(issue, key),
        ),
        ...(hasDates
          ? [
              ui.text(I18n.Date(Date.parse(issue.updatedAt), "monthDay"), {
                size: 12,
                color: "text-weaker",
                w: 48,
                textAlign: "end",
                noWrap: true,
                help: I18n.T("field.updated"),
              }),
            ]
          : []),
      ],
    )
  }

  return ({ groups, width, version, selected }: TaskViewProps) => {
    const rows: (Group | Issue)[] = groups.flatMap((group) => [
      group,
      ...(deps.isCollapsed(group.id) ? [] : group.issues),
    ])
    return ui.virtualList({
      key: "list",
      w: "full",
      h: "full",
      px: 10,
      count: rows.length,
      estimatedRowHeight: ROW_HEIGHT,
      version: `${version}:${width}:${selected}`,
      rowKey: (index) => rows[index]!.id,
      renderRow: (index) => {
        const item = rows[index]!
        return "issues" in item
          ? ui.col({ w: "full", h: HEADER_HEIGHT, justify: "end", pb: 2 }, [groupHeader(ctx, deps, item)])
          : row(item, width, item.id === selected)
      },
    })
  }
}
