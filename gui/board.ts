import ui from "@opencode/ui"
import { avatar, labelChip, priorityIcon, stateIcon } from "./bits"
import type { Issue } from "./linear"
import { fieldButton, groupHeader, workButton } from "./list"
import type { TaskViewDeps, TaskViewProps } from "./list"
import { boardColumns, columnAt, columnKey, stateForColumn } from "./tasks"
import type { Column, Group } from "./tasks"

const MIN_WIDTH = 232
const MAX_WIDTH = 320
const GAP = 8
/** Around the cards of a column. */
const CELL_PADDING = 4
const PADDING = 10
const MAX_LABELS = 3
/** Cards a column of a project shows before "Show more". */
const FIRST_CARDS = 15
/** How far the pointer goes before a press is a drag. */
const DRAG_THRESHOLD = 4

interface CardDrag {
  readonly id: string
  /** The column it comes from. */
  readonly from: number
  /** Where the pointer took it, from the start of the first column. */
  readonly startX: number
  x: number
  y: number
  isMoving: boolean
}

// A row of columns for each project. A card moves between the columns of its own project.
export function createBoard(ctx: WindowContext, deps: TaskViewDeps) {
  const I18n = ctx.GetService("I18n")
  const Toast = ctx.GetService("Toast")
  const { workspace, fields, work } = deps

  const changed = ctx.CreateSignal<[]>()
  /** Columns the user asked to see whole, as `cellKey`. */
  const expanded = new Set<string>()
  let drag: CardDrag | null = null
  let columns: readonly Column[] = []
  let columnWidth = MIN_WIDTH

  const cellKey = (group: Group, column: Column) => `cell:${group.id}:${column.key}`

  // `ui.dragItem` cannot hold something that takes a press, and a card opens on one. So a card moves itself, and the
  // columns being equally wide tells which one it is over.
  const targetOf = ({ startX, x }: CardDrag) => columnAt(startX + x, columnWidth + GAP, columns.length)

  const onDrag = (event: UiEvent, issue: Issue, from: number) => {
    if (event.phase === "down") {
      const isMirrored = I18n.Direction() === "rtl"
      const inCard = isMirrored ? columnWidth - 2 * CELL_PADDING - (event.x ?? 0) : (event.x ?? 0)
      drag = {
        id: issue.id,
        from,
        startX: from * (columnWidth + GAP) + CELL_PADDING + inCard,
        x: 0,
        y: 0,
        isMoving: false,
      }
      return
    }
    if (drag?.id !== issue.id) return
    if (event.phase === "move") {
      const dx = event.dx ?? 0
      drag.x = I18n.Direction() === "rtl" ? -dx : dx
      drag.y = event.dy ?? 0
      drag.isMoving ||= Math.hypot(drag.x, drag.y) > DRAG_THRESHOLD
      if (drag.isMoving) changed.Fire()
      return
    }
    const ended = drag
    const column = columns[targetOf(ended)]
    if (ended.isMoving && !event.cancelled && column) drop(issue.id, column)
    // The press that ends with it comes in the same step, and is no click.
    task.defer(() => {
      if (drag !== ended) return
      drag = null
      changed.Fire()
    })
  }

  const drop = (id: string, column: Column) => {
    const issue = workspace.issue(id)
    if (!issue) return
    const current = workspace.state(issue.stateId)
    if (current && columnKey(current) === column.key) return
    const state = stateForColumn(workspace.catalog().states, issue.teamId, column)
    if (state) void workspace.update(issue.id, { stateId: state.id })
    else
      Toast.Error(
        I18n.T("board.noStatus", { team: workspace.team(issue.teamId)?.name ?? "", status: column.name }),
      )
  }

  const card = (issue: Issue, column: number, isSelected: boolean) => {
    const state = workspace.state(issue.stateId)
    const user = issue.assigneeId ? workspace.user(issue.assigneeId) : undefined
    const labels = issue.labelIds.flatMap((id) => workspace.label(id) ?? [])

    const isMoving = drag?.id === issue.id && drag.isMoving

    return ui.col(
      {
        key: `card:${issue.id}`,
        role: "button",
        label: `${issue.identifier} ${issue.title}`,
        w: "full",
        px: 10,
        py: 8,
        gap: 6,
        radius: 8,
        fill: "surface-2",
        hover: "surface-hover",
        border: isSelected ? "border-focus" : "border-weak",
        focusable: true,
        hoverGroup: true,
        ...(isMoving && drag
          ? {
              raise: true,
              offset: { x: I18n.Direction() === "rtl" ? -drag.x : drag.x, y: drag.y },
              shadow: "floating" as const,
              cursor: "grabbing" as const,
            }
          : {}),
        onDrag: (event) => onDrag(event, issue, column),
        onPress: () => {
          if (!drag?.isMoving) deps.open(issue.id)
        },
      },
      [
        ui.row({ w: "full", h: 18, align: "center" }, [
          ui.text(issue.identifier, { size: 11, color: "text-weaker", tabular: true }),
          ui.spacer(),
          ...(issue.dueDate
            ? [
                ui.text(I18n.Date(Date.parse(`${issue.dueDate}T12:00:00`), "monthDay"), {
                  size: 11,
                  color: "text-weak",
                  help: I18n.T("field.due"),
                }),
              ]
            : []),
        ]),
        ui.text(issue.title, { color: "text-strong", wrap: true, maxLines: 3, w: "full" }),
        ...(labels.length > 0
          ? [
              ui.row({ w: "full", gap: 4, wrap: true }, [
                ...labels.slice(0, MAX_LABELS).map(labelChip),
                ...(labels.length > MAX_LABELS
                  ? [ui.text(`+${labels.length - MAX_LABELS}`, { size: 11, color: "text-weaker" })]
                  : []),
              ]),
            ]
          : []),
        ui.row({ ml: -5, mr: -5, align: "center" }, [
          fieldButton(`board-status:${issue.id}`, state?.name ?? "", stateIcon(state), (key) =>
            fields.status(issue, key),
          ),
          fieldButton(
            `board-priority:${issue.id}`,
            fields.priorityText(issue.priority),
            priorityIcon(issue.priority),
            (key) => fields.priority(issue, key),
          ),
          ui.spacer(),
          workButton(ctx, work, issue, `board-work:${issue.id}`),
          fieldButton(
            `board-assignee:${issue.id}`,
            user?.name ?? I18n.T("value.unassigned"),
            avatar(user),
            (key) => fields.assignee(issue, key),
          ),
        ]),
      ],
    )
  }

  const cell = (group: Group, index: number, issues: readonly Issue[], selected: string | null) => {
    const column = columns[index]!
    const key = cellKey(group, column)
    const cards = expanded.has(key) ? issues : issues.slice(0, FIRST_CARDS)
    const dragged = drag?.isMoving && group.issues.some((issue) => issue.id === drag?.id) ? drag : null
    const isTarget = dragged !== null && dragged.from !== index && targetOf(dragged) === index
    return ui.col(
      {
        key,
        label: column.name,
        w: columnWidth,
        minH: 48,
        pad: CELL_PADDING,
        gap: 6,
        radius: 10,
        fill: isTarget ? "accent-subtle" : "surface-1",
        // The dragged card goes over the other columns.
        ...(dragged?.from === index ? { raise: true } : {}),
      },
      [
        ...cards.map((issue) => card(issue, index, issue.id === selected)),
        ...(cards.length < issues.length
          ? [
              ui.button({
                key: `more:${key}`,
                text: I18n.T("board.more", { count: issues.length - cards.length }),
                size: "small",
                variant: "ghost",
                onPress: () => {
                  expanded.add(key)
                  changed.Fire()
                },
              }),
            ]
          : []),
      ],
    )
  }

  return {
    version: () => changed.Version(),
    render({ groups, width: available, version, selected }: TaskViewProps) {
      const issues = groups.flatMap((group) => group.issues)
      const teams = new Set(issues.map((issue) => issue.teamId))
      columns = boardColumns(
        workspace.catalog().states.filter((state) => teams.has(state.teamId)),
        issues,
      )
      const keys = new Map(workspace.catalog().states.map((state) => [state.id, columnKey(state)]))
      const byColumn = (items: readonly Issue[]) => {
        const result = new Map<string, Issue[]>()
        for (const issue of items) {
          const key = keys.get(issue.stateId) ?? ""
          const column = result.get(key)
          if (column) column.push(issue)
          else result.set(key, [issue])
        }
        return result
      }
      const totals = byColumn(issues)
      // As wide as shows them all, while that is a readable width.
      const share = Math.floor((available - 2 * PADDING + GAP) / columns.length) - GAP
      columnWidth = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, share))
      const width = columns.length * (columnWidth + GAP) - GAP + 2 * PADDING

      const lane = (group: Group) => {
        const own = byColumn(group.issues)
        return ui.col({ w: "full", pt: 8, gap: 6 }, [
          groupHeader(ctx, deps, group),
          ...(deps.isCollapsed(group.id)
            ? []
            : [
                ui.row(
                  { w: "full", gap: GAP, align: "stretch" },
                  columns.map((column, index) => cell(group, index, own.get(column.key) ?? [], selected)),
                ),
              ]),
        ])
      }

      return ui.row({ key: "board", w: "full", h: "full", scrollX: true }, [
        ui.col({ w: width, h: "full", px: PADDING }, [
          ui.row(
            { w: "full", h: 32, gap: GAP, align: "center" },
            columns.map((column) =>
              ui.row({ key: `column:${column.key}`, w: columnWidth, px: 8, gap: 8, align: "center" }, [
                stateIcon(column),
                ui.text(column.name, { weight: "medium", color: "text-chrome", truncate: true, shrink: true }),
                ui.text(I18n.Number(totals.get(column.key)?.length ?? 0), {
                  size: 12,
                  color: "text-weaker",
                }),
              ]),
            ),
          ),
          ui.virtualList({
            key: "lanes",
            w: "full",
            grow: 1,
            minH: 0,
            shrink: true,
            count: groups.length,
            estimatedRowHeight: 320,
            version: `${version}:${changed.Version()}:${selected}:${columnWidth}`,
            rowKey: (index) => groups[index]!.id,
            renderRow: (index) => lane(groups[index]!),
          }),
        ]),
      ])
    },
  }
}
