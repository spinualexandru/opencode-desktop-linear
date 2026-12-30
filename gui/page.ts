import ui from "@opencode/ui"

const PAGE = "tasks"
// The sidebar's padding beside its content, where the ruler is.
const SIDEBAR_PADDING = 14
// Without a sidebar, what the page leaves the host's main pane, so the ruler there still has a width to read.
const REMAINDER = 72
const MARGIN = 8
const HEADER_HEIGHT = 48

interface PageDeps {
  readonly title: string
  readonly icon: IconName
  readonly closeLabel: string
  readonly onOpen: () => void
  /** Draws the page in a space of this width. */
  readonly render: (view: View, width: number) => UiNode | null
}

// A page in the window's main pane, beside the sidebar, as Automations is. Plugins cannot add one, so this is made of
// two things they can: a settings page, which gives it a route (the host opens it, and leaves it on Escape or when
// something in the sidebar is picked), and `window.right`, which takes its space from the main pane while the route
// is active.
//
// That slot needs a width in points, and no API tells the sidebar's. A ruler does: see `ruler`.
export function createPage(ctx: WindowContext, deps: PageDeps) {
  const App = ctx.GetService("App")
  const Layout = ctx.GetService("Layout")
  const Tabs = ctx.GetService("Tabs")

  // A list the app already knows does not tell its rows again, so a reloaded plugin needs a new one.
  const load = ctx.GetService("System").Now()
  let sidebar = 0
  // What is left of the main pane. Only a hidden sidebar leaves any.
  let remainder = 0
  let lastTab: string | undefined
  let route: Contribution | null = null

  const isOpen = () => {
    const current = App.Route()
    return route !== null && current.kind === "settings" && current.settingsPage?.endsWith(`.${PAGE}`) === true
  }

  const open = () => {
    if (!route) return
    if (!isOpen()) {
      lastTab = Tabs.List().find((tab) => tab.active)?.id
      Layout.OpenSettings(PAGE)
    }
    deps.onOpen()
  }

  // Back to the session it was opened from, or to a new one.
  const close = () => {
    if (!isOpen()) return
    if (lastTab && Tabs.List().some((tab) => tab.id === lastTab)) Tabs.Focus(lastTab)
    else Tabs.Open()
  }

  // Tells the width of what it is in, live: a square with rows one point high shows as many rows as it is wide.
  const ruler = (key: string, onWidth: (width: number) => void) =>
    ui.box({ key, w: "full", aspect: 1, pin: { left: 0, right: 0, top: 0 }, opacity: 0 }, [
      ui.virtualList({
        key: `${key}:rows:${load}`,
        w: "full",
        h: "full",
        count: 2000,
        estimatedRowHeight: 1,
        version: 0,
        renderRow: () => ui.box({ w: "full", h: 1 }, []),
        onVisibleRows: (event) => onWidth(event.last ?? 0),
      }),
    ])

  const slot = ctx.AddSlot({
    id: "page",
    at: "window.right",
    render: (view, props) => {
      if (!isOpen() || Layout.Narrow() || !props.width) return null
      const hasSidebar = sidebar > 0 && remainder === 0
      const beside = hasSidebar ? sidebar + SIDEBAR_PADDING : REMAINDER
      // Without a sidebar it also covers the remainder.
      const left = hasSidebar ? MARGIN : MARGIN - REMAINDER
      const width = props.width - beside - left - MARGIN

      return ui.box({ key: "page", w: props.width - beside, h: "full" }, [
        ui.frame(
          {
            key: "page-panel",
            // One point out, as the host draws the border of its own panes.
            pin: { left: left - 1, right: MARGIN - 1, top: -1, bottom: MARGIN - 1 },
            radius: 10,
            clip: 10,
            fill: "bg-base",
            border: "border-weak",
          },
          [
            ui.row({ w: "full", h: HEADER_HEIGHT, pl: 16, pr: 10, align: "center" }, [
              ui.text(deps.title, { weight: "medium", color: "text-strong" }),
              ui.spacer(),
              ui.iconButton({
                key: "page-close",
                icon: "close-small",
                label: deps.closeLabel,
                help: deps.closeLabel,
                variant: "ghost",
                onPress: view.Handler(close),
              }),
            ]),
            ui.divider(),
            ui.box({ w: "full", grow: 1, minH: 0, shrink: true }, [deps.render(view, width)]),
          ],
        ),
      ])
    },
  })

  const addRoute = () =>
    ctx.AddSettingsPage({
      id: PAGE,
      title: deps.title,
      icon: deps.icon,
      render: (view) =>
        // A narrow window has no room beside the main pane, so there it is an ordinary settings page.
        Layout.Narrow()
          ? ui.box({ w: "full", h: 560 }, [deps.render(view, 0)])
          : ui.box({ w: "full", h: 1 }, [
              ruler("remainder", (width) => {
                if (width === remainder) return
                remainder = width
                slot.Refresh()
              }),
            ]),
    })

  App.RouteChanged.Connect(() => {
    // The next visit measures again.
    if (!isOpen()) remainder = 0
    slot.Refresh()
  })

  return {
    open,
    close,
    isOpen,
    /** Whether the app has a sidebar to put a row in, as far as this window has seen. */
    hasSidebar: () => sidebar > 0,
    /** There is a page only while there is something to show on it. */
    setAvailable(available: boolean) {
      if (available === (route !== null)) return
      if (available) route = addRoute()
      else {
        close()
        route?.Withdraw()
        route = null
      }
      slot.Refresh()
    },
    /** Goes in the sidebar, for the page to know its width. */
    sidebarRuler: () =>
      ruler("sidebar-width", (width) => {
        if (width === sidebar) return
        sidebar = width
        slot.Refresh()
      }),
  }
}
