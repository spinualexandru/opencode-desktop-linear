import ui from "@opencode/ui"
import type { Project } from "./linear"
import type { Navigation } from "./navigation"
import { visibilityButton } from "./sidebar"
import type { Workspace } from "./workspace"

const DIALOG = "linear-project"

interface LinkRequest {
  readonly name: string
  readonly anchor: string
  readonly onCreated: (id: string) => void
}

const sameTeams = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id))

export function createProjects(ctx: WindowContext, workspace: Workspace, navigation: Navigation) {
  const Dialog = ctx.GetService("Dialog")
  const I18n = ctx.GetService("I18n")
  const filter = ctx.CreateEditor()
  const name = ctx.CreateEditor()
  const summary = ctx.CreateEditor()
  const changed = ctx.CreateSignal<[]>()
  let base: Project | undefined
  let link: LinkRequest | undefined
  let teamIds: readonly string[] = []
  let saving = false

  const open = (project?: Project, request?: LinkRequest) => {
    if (saving) return
    const teams = workspace.catalog().teams
    base = project
    link = request
    teamIds = project?.teamIds ?? (teams.length === 1 ? [teams[0]!.id] : [])
    name.SetText(project?.name ?? request?.name ?? "")
    summary.SetText(project?.description ?? "")
    changed.Fire()
    Dialog.Open(DIALOG)
  }

  // Only replace memberships if they were edited and the list we started from is still current.
  const teamsChanged = () => !!base && !sameTeams(base.teamIds, teamIds)
  const staleTeams = () => {
    if (!base || !teamsChanged()) return false
    const current = workspace.project(base.id)
    return !current?.teamsComplete || !sameTeams(base.teamIds, current.teamIds)
  }
  const canSave = () =>
    !saving &&
    !!name.Text().trim() &&
    teamIds.length > 0 &&
    !staleTeams() &&
    (!base || name.Text().trim() !== base.name || summary.Text() !== (base.description ?? "") || teamsChanged())

  const submit = async () => {
    if (!Dialog.IsOpen(DIALOG) || !canSave()) return
    saving = true
    changed.Fire()
    const title = name.Text().trim()
    const description = summary.Text()
    const project = base
      ? await workspace.updateProject(base.id, {
          ...(title !== base.name ? { name: title } : {}),
          ...(description !== (base.description ?? "") ? { description } : {}),
          ...(teamsChanged() ? { teamIds } : {}),
        })
      : await workspace.createProject({ name: title, teamIds, ...(description ? { description } : {}) })
    saving = false
    changed.Fire()
    if (project) {
      link?.onCreated(project.id)
      if (Dialog.IsOpen(DIALOG)) Dialog.Close()
    }
  }

  name.Submitted.Connect(() => void submit())
  summary.Submitted.Connect(() => void submit())
  workspace.changed.Connect(() => {
    if (!Dialog.IsOpen(DIALOG)) return
    if (workspace.status().tag !== "connected" || (base && !workspace.project(base.id))) Dialog.Close()
  })

  ctx.AddDialog({
    id: DIALOG,
    title: I18n.T("field.project"),
    render: (view) => {
      const version = [changed.Version(), name.Version(), summary.Version(), workspace.changed.Version()].join(":")
      return view.Memo(DIALOG, version, () => {
        const teams = [...workspace.catalog().teams].sort((a, b) => a.name.localeCompare(b.name))
        return ui.frame({ w: "full", pad: 16, gap: 12, focusReturn: link?.anchor ?? DIALOG }, [
          ui.text(I18n.T(base ? "project.edit" : "project.new"), { weight: "medium", color: "text-strong" }),
          ui.field({
            key: "project-name",
            editor: name,
            label: I18n.T("project.name"),
            placeholder: I18n.T("project.name"),
            w: "full",
            readOnly: saving,
          }),
          ui.field({
            key: "project-summary",
            editor: summary,
            label: I18n.T("project.summary"),
            placeholder: I18n.T("project.summary"),
            w: "full",
            readOnly: saving,
          }),
          ui.text(I18n.T("project.teams"), { color: "text-weak" }),
          base && !base.teamsComplete
            ? ui.text(I18n.T("project.partial"), { w: "full", wrap: true, color: "text-weak" })
            : ui.col(
                { w: "full", maxH: 180, scrollY: true, gap: 6 },
                teams.map((team) =>
                  ui.checkbox({
                    key: `project-team:${team.id}`,
                    text: team.name,
                    checked: teamIds.includes(team.id),
                    disabled: saving,
                    onChange: ({ checked }) => {
                      teamIds = checked ? [...teamIds, team.id] : teamIds.filter((id) => id !== team.id)
                      changed.Fire()
                    },
                  }),
                ),
              ),
          ...(staleTeams() ? [ui.text(I18n.T("project.stale"), { w: "full", wrap: true, color: "text-weak" })] : []),
          ui.row({ w: "full", gap: 6, align: "center" }, [
            ui.spacer(),
            ui.button({
              key: "project-cancel",
              text: I18n.T("action.cancel"),
              variant: "ghost",
              disabled: saving,
              onPress: () => Dialog.Close(),
            }),
            ui.button({
              key: "project-submit",
              text: I18n.T(base ? "action.save" : link ? "project.createLink" : "project.create"),
              variant: "contrast",
              loading: saving,
              disabled: !canSave(),
              onPress: () => void submit(),
            }),
          ]),
        ])
      })
    },
  })

  const remove = async (project: Project) => {
    const confirmed = await Dialog.ConfirmAsync({
      title: I18n.T("project.delete.title", { name: project.name }),
      body: I18n.T("project.delete.body"),
      confirmLabel: I18n.T("project.delete"),
      destructive: true,
    })
    if (confirmed) await workspace.deleteProject(project.id)
  }

  const renderProject = (project: Project) => {
    const busy = workspace.isProjectBusy(project.id)
    const key = `project:${project.id}`
    return ui.settingsRow(
      {
        id: key,
        key,
        title: project.name,
        description: I18n.List(project.teamIds.flatMap((id) => workspace.team(id)?.name ?? [])),
        help: project.description,
      },
      ui.row({ gap: 6, align: "center" }, [
        visibilityButton(I18n, navigation, project.id, project.name),
        ui.button({
          key: `edit:${key}`,
          text: I18n.T("action.edit"),
          disabled: busy,
          onPress: () => open(project),
        }),
        ui.iconButton({
          key: `delete:${key}`,
          icon: "trash",
          label: I18n.T("project.delete"),
          help: I18n.T("project.delete"),
          variant: "ghost-muted",
          disabled: busy,
          onPress: () => void remove(project),
        }),
      ]),
    )
  }

  return {
    createForLink: (request: LinkRequest) => open(undefined, request),
    version: () => filter.Version(),
    render() {
      const { projects, teams } = workspace.catalog()
      const text = filter.Text().trim().toLowerCase()
      const matches = projects
        .filter((project) => project.name.toLowerCase().includes(text))
        .sort((a, b) => a.name.localeCompare(b.name))
      return [
        ui.row({ w: "full", align: "center", gap: 8, wrap: true }, [
          ui.field({
            key: "project-filter",
            editor: filter,
            icon: "magnifying-glass",
            label: I18n.T("project.search"),
            placeholder: I18n.T("project.search"),
            clearable: true,
            w: 220,
          }),
          ui.spacer(),
          ui.button({
            key: "project-new",
            text: I18n.T("project.new"),
            icon: "plus-small",
            disabled: teams.length === 0,
            onPress: () => open(),
          }),
        ]),
        matches.length === 0
          ? ui.text(I18n.T(text ? "picker.none" : "project.none"), { color: "text-weaker" })
          : ui.settingsList({}, matches.map(renderProject)),
      ]
    },
  }
}
