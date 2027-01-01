import plugin from "@opencode/plugin"
import type { Viewer } from "./linear"
import { createModelPicker } from "./model-picker"
import { createNavigation } from "./navigation"
import { createOpenCode } from "./opencode"
import { createPage } from "./page"
import { createPicker } from "./picker"
import { createScreen } from "./screen"
import { createSettings } from "./settings"
import { createSidebar } from "./sidebar"
import { createWork } from "./work"
import { createWorkspace } from "./workspace"

const SETTINGS = "settings"
/** How often the open page asks Linear for changes. */
const REFRESH_SECONDS = 60

export default plugin.defineWindow((ctx) => {
  const I18n = ctx.GetService("I18n")
  const Layout = ctx.GetService("Layout")
  const Store = ctx.GetService("Store")

  const links = Store.Value<Record<string, string>>("links", {})
  const hiddenTeams = Store.Value<string[]>("hidden-teams", [])
  const activity = Store.Value<Record<string, number>>("activity", {})

  const workspace = createWorkspace(ctx, {
    connection: Store.Value<Viewer | null>("connection", null),
    hiddenTeams,
    links,
  })
  const openCode = createOpenCode(ctx, activity)
  const navigation = createNavigation(ctx, workspace, hiddenTeams)
  const picker = createPicker(ctx)
  const work = createWork(ctx, { workspace, openCode, picker, modelPicker: createModelPicker(ctx), links })
  const isConnected = () => workspace.status().tag === "connected"
  const openSettings = () => Layout.OpenSettings(SETTINGS)

  ctx.AddSettingsPage({
    id: SETTINGS,
    title: I18n.T("title"),
    description: I18n.T("settings.description"),
    icon: "linear",
    entries: [
      { id: "linear-key", title: I18n.T("settings.key"), keywords: "linear api key token connect" },
      { id: "linear-sync", title: I18n.T("settings.sync"), keywords: "linear refresh" },
    ],
    render: createSettings(ctx, { workspace, openCode, picker, links, hiddenTeams, navigation }),
  })

  const screen = createScreen(ctx, { workspace, openCode, work, picker, links, activity, openSettings, navigation })
  const page = createPage(ctx, {
    title: I18n.T("tasks.title"),
    icon: "checklist",
    closeLabel: I18n.T("tasks.close"),
    onOpen: () => {
      openCode.refresh()
      workspace.refresh()
    },
    render: screen.render,
  })

  // Tasks, in the app's sidebar. The app decides where plugins go in it.
  const sidebar = ctx.AddSlot({
    id: "sidebar",
    at: "sidebar.section",
    render: createSidebar(ctx, workspace, navigation, page, work),
  })

  // With sessions as tabs the app has no sidebar, so there Tasks is in the title bar.
  ctx.AddTitlebarItem({
    id: "tasks",
    show: () =>
      isConnected() && !page.hasSidebar()
        ? { label: I18n.T("tasks.title"), icon: "checklist", pressed: page.isOpen() }
        : null,
    run: page.open,
  })

  ctx.AddCommand({
    id: "tasks",
    title: I18n.T("command.tasks"),
    group: I18n.T("title"),
    section: "navigation",
    enabled: isConnected,
    run: page.open,
  })
  ctx.AddCommand({
    id: "settings",
    title: I18n.T("command.settings"),
    group: I18n.T("title"),
    run: openSettings,
  })

  let wasConnected = false
  workspace.changed.Connect(() => {
    if (isConnected() === wasConnected) return
    wasConnected = isConnected()
    page.setAvailable(wasConnected)
    if (wasConnected) work.catchUp()
    sidebar.Refresh()
  })

  let isFocused = true
  ctx.FocusChanged.Connect((focused) => {
    isFocused = focused
    if (focused) workspace.refresh()
  })
  ctx.GetService("Servers").Changed.Connect(() => {
    if (!openCode.isLoaded()) openCode.refresh()
  })
  const tick = () => {
    if (isFocused && page.isOpen()) workspace.refresh()
    if (isConnected()) work.catchUp()
    task.delay(REFRESH_SECONDS, tick)
  }
  task.delay(REFRESH_SECONDS, tick)

  openCode.refresh()
  task.spawn(workspace.start)
})
