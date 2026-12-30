import ui from "@opencode/ui"
import { problem, projectMark } from "./bits"
import { API_KEY_PAGE } from "./linear"
import type { OpenCode, OpenCodeProject } from "./opencode"
import type { Picker } from "./picker"
import { timeAgo } from "./screen"
import { projectsByTeam } from "./tasks"
import type { Workspace } from "./workspace"

const NONE = "none"
const TABS = ["settings", "projects", "teams"] as const
type Tab = (typeof TABS)[number]

export interface SettingsDeps {
  readonly workspace: Workspace
  readonly openCode: OpenCode
  readonly picker: Picker
  readonly links: StoreValue<Record<string, string>>
  readonly hiddenTeams: StoreValue<string[]>
}

// Settings > Linear. The app's own pages with several parts, such as Extensions, have tabs too. Projects and Teams are
// there once a workspace is connected.
export function createSettings(ctx: WindowContext, deps: SettingsDeps) {
  const Dialog = ctx.GetService("Dialog")
  const I18n = ctx.GetService("I18n")
  const System = ctx.GetService("System")
  const { workspace, openCode, picker, links, hiddenTeams } = deps

  const changed = ctx.CreateSignal<[]>()
  const key = ctx.CreateEditor()
  let tab: Tab = "settings"

  const connect = async () => {
    if (await workspace.connect(key.Text())) {
      key.SetText("")
      openCode.refresh()
    } else if (workspace.status().tag === "disconnected") {
      // It was disabled while Linear answered, which took the focus.
      task.delay(0.05, () => {
        key.Focus()
        key.SelectAll()
      })
    }
  }
  key.Submitted.Connect(() => void connect())

  const disconnect = async () => {
    const isSure = await Dialog.ConfirmAsync({
      title: I18n.T("settings.disconnect.title"),
      body: I18n.T("settings.disconnect.body"),
      confirmLabel: I18n.T("settings.disconnect"),
      destructive: true,
    })
    if (!isSure) return
    tab = "settings"
    await workspace.disconnect()
  }

  const renderConnection = () => {
    const status = workspace.status()
    if (status.tag !== "connected") {
      const isConnecting = status.tag === "connecting"
      return [
        ui.settingsList({}, [
          ui.settingsRow(
            { id: "linear-key", title: I18n.T("settings.key"), description: I18n.T("settings.key.description") },
            ui.row({ gap: 6, align: "center" }, [
              ui.field({
                key: "linear-key-field",
                editor: key,
                label: I18n.T("settings.key"),
                placeholder: "lin_api_…",
                secure: true,
                disabled: isConnecting,
                invalid: status.tag === "disconnected" && status.error !== "",
                w: 220,
              }),
              ui.button({
                key: "linear-connect",
                text: I18n.T("settings.connect"),
                variant: "contrast",
                loading: isConnecting,
                disabled: !key.Text().trim(),
                onPress: () => void connect(),
              }),
            ]),
          ),
        ]),
        ...(status.tag === "disconnected" && status.error ? [problem(status.error)] : []),
        ui.row({}, [
          ui.button({
            key: "linear-create-key",
            text: I18n.T("settings.key.create"),
            icon: "square-arrow-top-right",
            size: "small",
            variant: "ghost",
            onPress: () => System.OpenExternal(API_KEY_PAGE),
          }),
        ]),
      ]
    }

    const error = workspace.syncError()
    const { teams, projects, labels } = workspace.catalog()
    const counts = I18n.List([
      I18n.T("count.tasks", { count: workspace.issues().length }),
      I18n.T("count.projects", { count: projects.length }),
      I18n.T("count.teams", { count: teams.length }),
      I18n.T("count.labels", { count: labels.filter((label) => !label.isGroup).length }),
    ])
    const synced = workspace.syncedAt()
    return [
      ui.settingsList({}, [
        ui.settingsRow(
          {
            id: "linear-key",
            title: status.viewer.organization,
            description: I18n.T("settings.connected", { name: status.viewer.name }),
          },
          ui.button({
            key: "linear-disconnect",
            text: I18n.T("settings.disconnect"),
            onPress: () => void disconnect(),
          }),
        ),
        ui.settingsRow(
          {
            id: "linear-sync",
            title: I18n.T("settings.sync"),
            description: workspace.isSyncing()
              ? I18n.T("sync.running")
              : synced === 0
                ? I18n.T("settings.sync.never")
                : I18n.T("settings.sync.description", { time: timeAgo(I18n, synced, System.Now()), counts }),
          },
          ui.button({
            key: "linear-sync-now",
            text: I18n.T("settings.sync.now"),
            icon: "refresh",
            loading: workspace.isSyncing(),
            onPress: workspace.sync,
          }),
        ),
      ]),
      ...(error ? [problem(error.message)] : []),
      ...(workspace.isTemporary()
        ? [ui.text(I18n.T("settings.temporary"), { size: 12, color: "text-weak", wrap: true, w: "full" })]
        : []),
      ...(workspace.isComplete()
        ? []
        : [ui.text(I18n.T("settings.incomplete"), { size: 12, color: "text-weak", wrap: true, w: "full" })]),
    ]
  }

  const pickProject = (project: OpenCodeProject, anchor: string) => {
    const { projects, teams } = workspace.catalog()
    const linked = links.Get()[project.key]
    picker.open({
      anchor,
      placeholder: I18n.T("pick.project"),
      selected: [linked ?? NONE],
      sections: [
        { choices: [{ id: NONE, label: I18n.T("projects.unlinked"), icon: () => projectMark(undefined) }] },
        ...projectsByTeam(projects, teams, linked).map((entry) => ({
          title: entry.team.name,
          choices: entry.projects.map((item) => ({
            id: item.id,
            label: item.name,
            icon: () => projectMark(item),
          })),
        })),
      ],
      onPick: (id) => {
        const { [project.key]: _, ...others } = links.Get()
        links.Set(id === NONE ? others : { ...others, [project.key]: id })
      },
    })
  }

  const renderProjects = () => {
    const projects = openCode.projects()
    const intro = ui.text(I18n.T("projects.description"), { color: "text-weak", wrap: true, w: "full" })
    if (projects.length === 0)
      return [
        intro,
        openCode.error()
          ? problem(openCode.error())
          : ui.text(I18n.T(openCode.isLoaded() ? "projects.none" : "projects.loading"), { color: "text-weaker" }),
      ]
    return [
      intro,
      ui.settingsList(
        {},
        projects.map((project) => {
          const linked = workspace.project(links.Get()[project.key] ?? "")
          const anchor = `link:${project.key}`
          return ui.settingsRow(
            {
              id: anchor,
              key: `row:${project.key}`,
              title: project.name,
              description: project.server ? `${project.server} · ${project.directory}` : project.directory,
            },
            ui.row(
              {
                key: anchor,
                role: "button",
                label: I18n.T("projects.pick", { name: project.name }),
                h: 28,
                maxW: 260,
                px: 8,
                gap: 8,
                align: "center",
                radius: 6,
                hover: "surface-hover",
                focusable: true,
                onPress: () => pickProject(project, anchor),
              },
              [
                ...(linked ? [projectMark(linked)] : []),
                ui.text(linked?.name ?? I18n.T("projects.unlinked"), {
                  weight: "medium",
                  color: linked ? "text-strong" : "text-weaker",
                  truncate: true,
                  shrink: true,
                }),
                ui.icon("chevron-down", { size: 14, color: "icon-weak" }),
              ],
            ),
          )
        }),
      ),
    ]
  }

  const renderTeams = () => {
    const { teams, projects } = workspace.catalog()
    const hidden = hiddenTeams.Get()
    return [
      ui.text(I18n.T("teams.description"), { color: "text-weak", wrap: true, w: "full" }),
      ui.settingsList(
        {},
        [...teams]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((team) =>
            ui.settingsRow(
              {
                id: `team:${team.id}`,
                key: `team:${team.id}`,
                title: team.name,
                description: `${team.key} · ${I18n.T("count.projects", {
                  count: projects.filter((project) => project.teamIds.includes(team.id)).length,
                })}`,
              },
              ui.switch({
                key: `show:${team.id}`,
                label: I18n.T("teams.show", { name: team.name }),
                checked: !hidden.includes(team.id),
                onChange: (event) =>
                  hiddenTeams.Set(
                    event.checked ? hidden.filter((id) => id !== team.id) : [...hidden, team.id],
                  ),
              }),
            ),
          ),
      ),
    ]
  }

  return (view: View) => {
    const memo = [
      changed.Version(),
      workspace.changed.Version(),
      openCode.changed.Version(),
      links.Version(),
      hiddenTeams.Version(),
      key.Version(),
    ].join(":")

    return view.Memo("linear-settings", memo, () => {
      const isConnected = workspace.status().tag === "connected"
      const current = isConnected ? tab : "settings"
      return ui.col({ w: "full", gap: 16 }, [
        ui.row({ w: "full" }, [
          ui.tabs({
            key: "linear-tabs",
            label: I18n.T("title"),
            value: current,
            items: TABS.filter((id) => isConnected || id === "settings").map((id) => ({
              id,
              label: I18n.T(`settings.tab.${id}`),
            })),
            onChange: view.Handler((event) => {
              tab = TABS.find((id) => id === event.value) ?? "settings"
              if (tab === "projects") openCode.refresh()
              changed.Fire()
            }),
          }),
        ]),
        ...(current === "projects" ? renderProjects() : current === "teams" ? renderTeams() : renderConnection()),
      ])
    })
  }
}
