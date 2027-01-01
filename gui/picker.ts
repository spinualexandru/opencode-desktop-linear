import ui from "@opencode/ui"

const POPOVER = "picker"
const WIDTH = 280
const ROW_HEIGHT = 30
const MAX_HEIGHT = 330

export interface Choice {
  readonly id: string
  readonly label: string
  readonly detail?: string
  readonly icon?: () => UiNode
}

export interface Section {
  readonly title?: string
  readonly choices: readonly Choice[]
}

export interface PickRequest {
  /** The `key` of the element it opens beside. */
  readonly anchor: string
  readonly placeholder: string
  readonly sections: readonly Section[]
  readonly selected: readonly string[]
  /** Show the top choices on open even when the current selection is further down. */
  readonly focusFirst?: boolean
  /** A list of several stays open, and shows the selection this returns. */
  readonly onPick: (id: string) => readonly string[] | void
  /** A choice made of what was typed, such as a date. */
  readonly typed?: (text: string) => Choice | null
  /** Offer creation only for a nonempty search with no matches. */
  readonly onCreate?: (text: string) => void
}

type Row = { readonly kind: "title"; readonly title: string } | { readonly kind: "choice"; readonly choice: Choice }

// One searchable list for every field: a status, a project under its team, several labels.
export function createPicker(ctx: WindowContext) {
  const I18n = ctx.GetService("I18n")
  const Popover = ctx.GetService("Popover")

  const changed = ctx.CreateSignal<[]>()
  const filter = ctx.CreateEditor()
  let request: PickRequest | null = null
  let selected: readonly string[] = []
  /** The row the arrow keys are on. */
  let active = 0

  const rowsOf = (current: PickRequest): Row[] => {
    const text = filter.Text().trim().toLowerCase()
    const typed = text ? current.typed?.(text) : null
    const rows: Row[] = typed ? [{ kind: "choice", choice: typed }] : []
    for (const section of current.sections) {
      const isWhole = section.title?.toLowerCase().includes(text) === true
      const choices = section.choices.filter((choice) => isWhole || choice.label.toLowerCase().includes(text))
      if (choices.length === 0) continue
      if (section.title) rows.push({ kind: "title", title: section.title })
      for (const choice of choices) rows.push({ kind: "choice", choice })
    }
    return rows
  }

  const move = (rows: readonly Row[], from: number, step: 1 | -1) => {
    for (let index = from + step; index >= 0 && index < rows.length; index += step)
      if (rows[index]!.kind === "choice") return index
    return rows[from]?.kind === "choice" ? from : -1
  }

  const pick = (choice: Choice) => {
    if (!request) return
    const next = request.onPick(choice.id)
    if (next) {
      selected = next
      changed.Fire()
      filter.Focus()
    } else Popover.Close()
  }

  filter.Changed.Connect(() => {
    if (!request) return
    active = move(rowsOf(request), -1, 1)
    changed.Fire()
  })
  filter.KeyPressed.Connect((key) => {
    if (!request) return
    if (key === "Escape") {
      Popover.Close()
      return
    }
    active = move(rowsOf(request), active, key === "ArrowDown" ? 1 : -1)
    changed.Fire()
  })
  const create = (current: PickRequest) => {
    const text = filter.Text().trim()
    if (!text || !current.onCreate || request !== current) return
    Popover.Close()
    current.onCreate(text)
  }
  filter.Submitted.Connect(() => {
    if (!request) return
    const rows = rowsOf(request)
    if (!rows.length) return create(request)
    const row = rows[active]
    if (row?.kind === "choice") pick(row.choice)
  })

  const renderRow = (row: Row, index: number) => {
    if (row.kind === "title")
      return ui.row({ w: "full", h: ROW_HEIGHT, px: 8, align: "end", pb: 5 }, [
        ui.text(row.title, { size: 11, weight: "medium", color: "text-weaker", truncate: true, shrink: true }),
      ])
    const { choice } = row
    const isSelected = selected.includes(choice.id)
    return ui.row(
      {
        key: `choice:${choice.id}`,
        role: "button",
        label: choice.label,
        w: "full",
        h: ROW_HEIGHT,
        px: 8,
        gap: 8,
        align: "center",
        radius: 6,
        hover: "surface-hover",
        ...(index === active ? { fill: "surface-hover" as const } : {}),
        onPress: () => pick(choice),
      },
      [
        ...(choice.icon ? [ui.box({ w: 16, h: 16, center: true }, [choice.icon()])] : []),
        ui.text(choice.label, { color: "text-chrome", truncate: true, shrink: true, grow: 1 }),
        ...(choice.detail ? [ui.text(choice.detail, { size: 12, color: "text-weaker", noWrap: true })] : []),
        ...(isSelected ? [ui.icon("check-small", { size: 16, color: "icon-base" })] : []),
      ],
    )
  }

  ctx.AddPopover({
    id: POPOVER,
    width: WIDTH,
    render: (view) => {
      if (!request) return null
      const current = request
      return view.Memo("picker", `${changed.Version()}:${filter.Version()}`, () => {
        const rows = rowsOf(current)
        return ui.col({ w: WIDTH, pad: 6, gap: 6, radius: 10, fill: "surface-1", shadow: "floating" }, [
          ui.field({
            key: "picker-filter",
            editor: filter,
            icon: "magnifying-glass",
            placeholder: current.placeholder,
            label: current.placeholder,
            keys: ["ArrowUp", "ArrowDown", "Escape"],
            w: "full",
          }),
          rows.length === 0 && current.onCreate && filter.Text().trim()
            ? ui.button({
                key: "picker-create",
                text: I18n.T("picker.create"),
                icon: "plus-small",
                onPress: () => create(current),
              })
            : rows.length === 0
            ? ui.text(I18n.T("picker.none"), { color: "text-weaker", px: 8, py: 6 })
            : ui.virtualList({
                key: "picker-rows",
                w: "full",
                h: Math.min(MAX_HEIGHT, rows.length * ROW_HEIGHT),
                count: rows.length,
                estimatedRowHeight: ROW_HEIGHT,
                version: `${changed.Version()}:${filter.Text()}`,
                scrollToIndex: Math.max(0, active),
                renderRow: (index) => renderRow(rows[index]!, index),
              }),
        ])
      })
    },
  })

  return {
    open(next: PickRequest) {
      request = next
      selected = next.selected
      filter.SetText("")
      const rows = rowsOf(next)
      const at = rows.findIndex((row) => row.kind === "choice" && selected.includes(row.choice.id))
      active = next.focusFirst || at < 0 ? move(rows, -1, 1) : at
      changed.Fire()
      Popover.Open({ id: POPOVER, anchorKey: next.anchor, triggerKey: next.anchor, gap: 4 })
      task.defer(() => filter.Focus())
    },
  }
}

export type Picker = ReturnType<typeof createPicker>
