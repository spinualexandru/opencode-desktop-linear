import ui from "@opencode/ui"
import { makerIcon } from "./bits"
import { effortLabel, effortScale, listModels, withUsed } from "./models"
import type { ModelChoice, ModelRow, ModelSection, Used } from "./models"
import type { ModelCatalog } from "./opencode"

const POPOVER = "models"
// The measures of the app's own selector.
const WIDTH = 480
const ROW_HEIGHT = 31
const MAX_HEIGHT = 358
/** How long a project OpenCode is still opening gets to list its models. */
const OPENING_SECONDS = 6
/** With more efforts than this their names are cut short. */
const ROOMY = 6
const SHORT: Readonly<Record<string, string>> = { minimal: "Min", medium: "Med", xhigh: "Xhigh" }

export interface ModelRequest {
  /** The `key` of the element it opens beside. */
  readonly anchor: string
  /** The model it opens on. */
  readonly current: string | null
  readonly load: () => Promise<ModelCatalog>
  /** Says what a pick does, under the list. */
  readonly note: string
  readonly onNote: () => void
  readonly onPick: (choice: ModelChoice) => void
}

type Row = { readonly kind: "title"; readonly section: ModelSection } | { readonly kind: "model"; readonly row: ModelRow }

// The model selector of OpenCode's prompt box. Plugins cannot open that one, so this is made to look and work like it.
// Two things differ. A pick starts work here, so an effort is picked before the model and goes for all of them, not
// only for the model in use. And the app does not tell plugins its favorites and recent models, so these are the
// plugin's own.
export function createModelPicker(ctx: WindowContext) {
  const I18n = ctx.GetService("I18n")
  const Popover = ctx.GetService("Popover")
  const Store = ctx.GetService("Store")

  const favorites = Store.Value<string[]>("favorite-models", [])
  const used = Store.Value<Used[]>("used-models", [])

  const changed = ctx.CreateSignal<[]>()
  const filter = ctx.CreateEditor()
  let request: ModelRequest | null = null
  let catalog: ModelCatalog | null = null
  let error = ""
  let isOpening = false
  /** The effort picked since it opened. */
  let asked: string | null = null
  /** The id of the row the arrow keys are on. */
  let active = ""

  const rowsNow = (): Row[] => {
    if (!catalog || !request) return []
    const { initial, models } = catalog
    const recent = used.Get()
    // The first time there is nothing recent, so it starts with what a new session would use.
    const lead = request.current ?? (recent.length === 0 ? initial : null)
    const sections = listModels(models, {
      favorites: favorites.Get(),
      used: lead ? withUsed(recent, lead, recent.find((entry) => entry.key === lead)?.effort ?? null) : recent,
      search: filter.Text(),
      asked,
    })
    return sections.flatMap((section): Row[] => [
      { kind: "title", section },
      ...section.rows.map((row): Row => ({ kind: "model", row })),
    ])
  }

  const activeIn = (rows: readonly Row[]) => {
    const models = rows.flatMap((row) => (row.kind === "model" ? [row.row] : []))
    return models.find((row) => row.id === active) ?? models[0]
  }

  const move = (step: 1 | -1) => {
    const models = rowsNow().flatMap((row) => (row.kind === "model" ? [row.row] : []))
    const from = models.findIndex((row) => row.id === active)
    active = models[Math.min(models.length - 1, Math.max(0, from + step))]?.id ?? ""
    changed.Fire()
  }

  const pick = (row: ModelRow) => {
    if (!request) return
    used.Set(withUsed(used.Get(), row.model.key, row.effort))
    request.onPick(row)
    Popover.Close()
  }

  const stepEffort = (step: 1 | -1) => {
    const row = activeIn(rowsNow())
    if (!row || row.model.efforts.length === 0) return
    const { efforts } = row.model
    const from = row.effort ? efforts.indexOf(row.effort) : -1
    asked = efforts[Math.min(efforts.length - 1, Math.max(0, from + step))]!
    changed.Fire()
  }

  let loads = 0
  const load = (current: ModelRequest) => {
    const turn = ++loads
    error = ""
    task.spawn(async () => {
      try {
        const loaded = await current.load()
        if (turn !== loads) return
        // A project that was not open yet has no models at first, and tells when it does.
        if (loaded.models.length === 0 && isOpening) return
        catalog = loaded
        active = activeIn(rowsNow())?.id ?? ""
      } catch (reason) {
        if (turn !== loads) return
        error = reason instanceof Error ? reason.message : String(reason)
      }
      changed.Fire()
    })
  }

  let reload: TaskHandle | null = null
  ctx
    .GetService("Server")
    .OnEvent("model.updated", { server: "*" })
    .Connect(() => {
      // It comes several times in a row.
      if (reload) task.cancel(reload)
      reload = task.delay(0.2, () => {
        reload = null
        if (request && Popover.IsOpen(POPOVER)) load(request)
      })
    })

  filter.Changed.Connect(() => {
    if (!request) return
    active = ""
    active = activeIn(rowsNow())?.id ?? ""
    changed.Fire()
  })
  filter.KeyPressed.Connect((key) => {
    if (key === "Escape") {
      if (filter.Text()) filter.SetText("")
      else Popover.Close()
    } else if (key === "ArrowDown") move(1)
    else if (key === "ArrowUp") move(-1)
    else {
      const isForward = (key === "ArrowRight") === (I18n.Direction() !== "rtl")
      stepEffort(isForward ? 1 : -1)
    }
  })
  filter.Submitted.Connect(() => {
    const row = activeIn(rowsNow())
    if (row) pick(row)
  })

  const titleOf = (section: ModelSection) =>
    section.heading === "provider" ? section.title : I18n.T(`models.${section.heading}`)

  const renderModel = (row: ModelRow) => {
    const { model, effort } = row
    const isFavorite = favorites.Get().includes(model.key)
    const offer = model.free
      ? I18n.T("models.offer.free")
      : model.factor === null
        ? null
        : I18n.T("models.offer.off", { percent: Math.round((1 - model.factor) * 100) })
    return ui.row(
      {
        key: `model:${row.id}`,
        role: "button",
        label: [model.name, effort && effortLabel(effort), row.showsProvider && model.provider, offer]
          .filter(Boolean)
          .join(", "),
        w: "full",
        h: ROW_HEIGHT,
        pl: 8,
        pr: 5,
        gap: 8,
        align: "center",
        radius: 5,
        hover: "surface-hover",
        hoverGroup: true,
        ...(row.id === active ? { fill: "surface-selected" as const } : {}),
        onPress: () => pick(row),
      },
      [
        makerIcon(model.maker),
        ui.row({ grow: 1, shrink: true, minW: 0, gap: 6, align: "center" }, [
          ui.text(model.name, { color: "text-strong", truncate: true, shrink: true }),
          ...(effort ? [ui.text(effortLabel(effort), { color: "text-weak", noWrap: true })] : []),
          ...(row.showsProvider
            ? [ui.text(`·  ${model.provider}`, { color: "text-weaker", truncate: true, shrink: true })]
            : []),
          ...(offer ? [ui.text(offer, { color: "accent", noWrap: true })] : []),
        ]),
        ui.box({ revealOnHover: true }, [
          ui.iconButton({
            key: `star:${row.id}`,
            icon: isFavorite ? "star-on" : "star",
            label: I18n.T(isFavorite ? "models.unfavorite" : "models.favorite"),
            help: I18n.T(isFavorite ? "models.unfavorite" : "models.favorite"),
            size: "small",
            variant: "ghost-muted",
            pressed: isFavorite,
            onPress: () => {
              const { key } = model
              const others = favorites.Get().filter((other) => other !== key)
              favorites.Set(isFavorite ? others : [...others, key])
              active = activeIn(rowsNow())?.id ?? ""
              changed.Fire()
              filter.Focus()
            },
          }),
        ]),
      ],
    )
  }

  const renderRow = (row: Row) =>
    row.kind === "model"
      ? renderModel(row.row)
      : ui.row({ w: "full", h: ROW_HEIGHT, px: 8, align: "end", pb: 7 }, [
          ui.text(titleOf(row.section), {
            size: 11.5,
            weight: "medium",
            color: "text-weak",
            truncate: true,
            shrink: true,
          }),
        ])

  const renderEfforts = (rows: readonly Row[]) => {
    const row = activeIn(rows)
    const own = row?.model.efforts ?? []
    // The highlighted model's. One without any still leaves the others to choose for.
    const levels =
      own.length > 0 ? own : effortScale(rows.flatMap((item) => (item.kind === "model" ? item.row.model.efforts : [])))
    if (levels.length === 0) return []
    const current = own.length > 0 ? row?.effort : asked
    return [
      ui.divider(),
      ui.row(
        { key: "model-efforts", role: "group", label: I18n.T("models.effort"), w: "full", pad: 10, gap: 2 },
        levels.map((level) => {
          const isOn = level === current
          const name = effortLabel(level)
          const text = levels.length > ROOMY ? (SHORT[level] ?? name) : name
          return ui.box(
            {
              key: `effort:${level}`,
              role: "button",
              label: name,
              // A longer name gets more of the room.
              grow: text.length + 3,
              minW: 0,
              h: 24,
              center: true,
              radius: 4,
              ...(isOn ? { fill: "surface-selected" as const } : { hover: "surface-hover" as const }),
              onPress: () => {
                asked = level
                changed.Fire()
                filter.Focus()
              },
            },
            [
              ui.text(text, {
                size: 12,
                noWrap: true,
                ...(isOn ? { weight: "medium" as const, color: "text-strong" as const } : { color: "text-weak" as const }),
              }),
            ],
          )
        }),
      ),
    ]
  }

  const renderList = (rows: readonly Row[], current: ModelRequest) => {
    if (error)
      return ui.col({ w: "full", px: 15, py: 10, gap: 8, align: "start" }, [
        ui.text(error, { color: "text-weak", wrap: true, w: "full" }),
        ui.button({ key: "models-retry", text: I18n.T("action.retry"), size: "small", onPress: () => load(current) }),
      ])
    if (!catalog) return ui.box({ w: "full", h: 96, center: true }, [ui.loader({ size: 16 })])
    if (rows.length === 0)
      return ui.text(I18n.T("models.none"), { color: "text-weaker", px: 15, py: 10 })
    const at = rows.findIndex((row) => row.kind === "model" && row.row.id === active)
    return ui.virtualList({
      key: "model-rows",
      w: "full",
      h: Math.min(MAX_HEIGHT, rows.length * ROW_HEIGHT + 4),
      px: 7,
      count: rows.length,
      estimatedRowHeight: ROW_HEIGHT,
      version: [changed.Version(), favorites.Version(), filter.Text()].join(":"),
      // The first model keeps its heading in view.
      scrollToIndex: at <= 1 ? 0 : at,
      renderRow: (index) => renderRow(rows[index]!),
    })
  }

  ctx.AddPopover({
    id: POPOVER,
    title: I18n.T("models.title"),
    width: WIDTH,
    render: (view) => {
      if (!request) return null
      const current = request
      const version = [changed.Version(), filter.Version(), favorites.Version(), used.Version()].join(":")
      return view.Memo("models", version, () => {
        const rows = rowsNow()
        return ui.col({ w: WIDTH, radius: 8, fill: "surface-1", shadow: "floating" }, [
          ui.box({ w: "full", pt: 7, px: 7, pb: 2 }, [
            ui.field({
              key: "model-filter",
              editor: filter,
              placeholder: I18n.T("models.search"),
              label: I18n.T("models.search"),
              clearable: true,
              // In a search the arrows move through its text.
              keys: ["ArrowUp", "ArrowDown", "Escape", ...(filter.Text() ? [] : ["ArrowLeft", "ArrowRight"])],
              w: "full",
            }),
          ]),
          renderList(rows, current),
          ...renderEfforts(rows),
          ui.divider(),
          ui.row(
            {
              key: "model-note",
              role: "button",
              label: current.note,
              w: "full",
              h: 34,
              px: 15,
              gap: 6,
              align: "center",
              hover: "surface-hover",
              help: I18n.T("models.project"),
              onPress: current.onNote,
            },
            [
              ui.icon("folder", { size: 13, color: "icon-weaker" }),
              ui.text(current.note, { size: 12, color: "text-weak", truncate: true, shrink: true }),
              ui.icon("chevron-down", { size: 12, color: "icon-weaker" }),
            ],
          ),
        ])
      })
    },
  })

  return {
    open(next: ModelRequest) {
      request = next
      catalog = null
      asked = null
      active = ""
      isOpening = true
      filter.SetText("")
      load(next)
      task.delay(OPENING_SECONDS, () => {
        if (request !== next) return
        isOpening = false
        if (!catalog && !error) load(next)
      })
      changed.Fire()
      Popover.Open({ id: POPOVER, anchorKey: next.anchor, triggerKey: next.anchor, gap: 6 })
      task.defer(() => filter.Focus())
    },
  }
}

export type ModelPicker = ReturnType<typeof createModelPicker>
