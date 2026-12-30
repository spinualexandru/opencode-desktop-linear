import ui from "@opencode/ui"
import { DEFAULT_SORT, SORT_FIELDS } from "./tasks"
import type { SortField, SortRule } from "./tasks"

const POPOVER = "sort"
const WIDTH = 330

const isField = (value: string | undefined): value is SortField => SORT_FIELDS.some((field) => field === value)

// What the tasks are sorted by: one field, or several where each one settles what the ones above it leave equal.
export function createSort(ctx: WindowContext, rules: StoreValue<SortRule[]>) {
  const I18n = ctx.GetService("I18n")
  const Popover = ctx.GetService("Popover")

  const current = (): readonly SortRule[] => (rules.Get().length > 0 ? rules.Get() : DEFAULT_SORT)
  const replace = (index: number, rule: SortRule) =>
    rules.Set(current().map((other, at) => (at === index ? rule : other)))

  ctx.AddPopover({
    id: POPOVER,
    width: WIDTH,
    render: (view) =>
      view.Memo("sort", rules.Version(), () => {
        const chosen = current()
        const unused = SORT_FIELDS.filter((field) => !chosen.some((rule) => rule.field === field))

        const row = (rule: SortRule, index: number) =>
          ui.row({ key: `rule:${rule.field}`, w: "full", gap: 4, align: "center" }, [
            ui.text(I18n.T(index === 0 ? "sort.by" : "sort.then"), { size: 12, color: "text-weaker", w: 48 }),
            ui.select({
              key: `field:${index}`,
              label: I18n.T(index === 0 ? "sort.by" : "sort.then"),
              value: rule.field,
              options: SORT_FIELDS.filter((field) => field === rule.field || unused.includes(field)).map((field) => ({
                value: field,
                label: I18n.T(`sort.${field}`),
              })),
              onChange: (event) => {
                if (isField(event.value)) replace(index, { field: event.value, reverse: false })
              },
            }),
            ui.spacer(),
            ui.button({
              key: `reverse:${index}`,
              text: I18n.T(`sort.${rule.field}.${rule.reverse ? "reverse" : "natural"}`),
              size: "small",
              variant: "ghost",
              onPress: () => replace(index, { ...rule, reverse: !rule.reverse }),
            }),
            ...(index > 0
              ? [
                  ui.iconButton({
                    key: `raise:${index}`,
                    icon: "arrow-up",
                    label: I18n.T("sort.raise"),
                    help: I18n.T("sort.raise"),
                    size: "small",
                    variant: "ghost-muted",
                    onPress: () =>
                      rules.Set([
                        ...chosen.slice(0, index - 1),
                        rule,
                        chosen[index - 1]!,
                        ...chosen.slice(index + 1),
                      ]),
                  }),
                ]
              : []),
            ...(chosen.length > 1
              ? [
                  ui.iconButton({
                    key: `remove:${index}`,
                    icon: "close-small",
                    label: I18n.T("sort.remove"),
                    help: I18n.T("sort.remove"),
                    size: "small",
                    variant: "ghost-muted",
                    onPress: () => rules.Set(chosen.filter((other) => other !== rule)),
                  }),
                ]
              : []),
          ])

        return ui.col({ w: WIDTH, pad: 10, gap: 6, radius: 10, fill: "surface-1", shadow: "floating" }, [
          ...chosen.map(row),
          ui.row({ w: "full", pt: 4, gap: 4 }, [
            ui.button({
              key: "add",
              text: I18n.T("sort.add"),
              icon: "plus-small",
              size: "small",
              variant: "ghost",
              disabled: unused.length === 0,
              onPress: () => rules.Set([...chosen, { field: unused[0]!, reverse: false }]),
            }),
            ui.spacer(),
            ui.button({
              key: "reset",
              text: I18n.T("sort.reset"),
              size: "small",
              variant: "ghost",
              onPress: () => rules.Set([...DEFAULT_SORT]),
            }),
          ]),
        ])
      }),
  })

  return {
    current,
    /** Such as "Status, Priority". */
    summary: () =>
      current()
        .map((rule) => I18n.T(`sort.${rule.field}`))
        .join(", "),
    toggle: (anchor: string) => Popover.Toggle({ id: POPOVER, anchorKey: anchor, triggerKey: anchor, gap: 4 }),
  }
}
