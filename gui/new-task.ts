import ui from "@opencode/ui"
import type { TaskScope } from "./navigation"
import { projectsByTeam } from "./tasks"
import type { Workspace } from "./workspace"

const DIALOG = "new-task"

export function createNewTask(ctx: WindowContext, workspace: Workspace, open: (id: string) => void) {
  const Dialog = ctx.GetService("Dialog")
  const I18n = ctx.GetService("I18n")
  const title = ctx.CreateEditor()
  const description = ctx.CreateEditor()
  const changed = ctx.CreateSignal<[]>()
  let teamId = ""
  let projectId = ""
  let projectMilestoneId = ""
  let saving = false

  const projectsFor = (id: string) => {
    const team = workspace.team(id)
    if (!team) return []
    return projectsByTeam(workspace.catalog().projects, [team], projectId)[0]?.projects ?? []
  }

  const submit = async () => {
    if (saving || !Dialog.IsOpen(DIALOG) || !title.Text().trim()) return
    if (!teamId) return
    saving = true
    changed.Fire()
    const issue = await workspace.createIssue({
      teamId,
      title: title.Text(),
      ...(description.Text().trim() ? { description: description.Text() } : {}),
      ...(projectId ? { projectId } : {}),
      ...(projectMilestoneId ? { projectMilestoneId } : {}),
    })
    saving = false
    changed.Fire()
    if (issue && Dialog.IsOpen(DIALOG)) {
      Dialog.Close()
      open(issue.id)
    }
  }

  title.Submitted.Connect(() => void submit())
  description.Submitted.Connect(() => void submit())
  workspace.changed.Connect(() => {
    if (!Dialog.IsOpen(DIALOG)) return
    if (workspace.status().tag !== "connected") {
      Dialog.Close()
      return
    }
    if (!workspace.visibleTeams().some((team) => team.id === teamId)) teamId = ""
    if (projectId && !projectsFor(teamId).some((project) => project.id === projectId)) projectId = ""
    if (projectMilestoneId && workspace.milestone(projectMilestoneId)?.projectId !== projectId) projectMilestoneId = ""
  })

  ctx.AddDialog({
    id: DIALOG,
    title: I18n.T("new.title"),
    render: (view) => {
      const version = [changed.Version(), title.Version(), description.Version(), workspace.changed.Version()].join(":")
      return view.Memo(DIALOG, version, () => {
        const teams = workspace.visibleTeams().sort((a, b) => a.name.localeCompare(b.name))
        const projects = projectsFor(teamId)
        const milestones = workspace.milestonesFor(projectId)
        return ui.frame({ w: "full", pad: 16, gap: 12, focusReturn: DIALOG }, [
          ui.text(I18n.T("new.title"), { weight: "medium", color: "text-strong" }),
          ui.field({
            key: "new-title",
            editor: title,
            label: I18n.T("field.title"),
            placeholder: I18n.T("field.title"),
            w: "full",
            readOnly: saving,
          }),
          ui.field({
            key: "new-description",
            editor: description,
            label: I18n.T("field.description"),
            placeholder: I18n.T("field.description"),
            multiline: true,
            w: "full",
            minH: 100,
            readOnly: saving,
          }),
          ui.row({ w: "full", align: "center", gap: 8 }, [
            ui.text(I18n.T("field.team"), { w: 70, color: "text-weak" }),
            ui.select({
              key: "new-team",
              label: I18n.T("field.team"),
              placeholder: I18n.T("new.pickTeam"),
              value: teamId,
              options: teams.map(({ id, name }) => ({ value: id, label: name })),
              disabled: saving,
              onChange: ({ value }) => {
                if (!value || teamId === value) return
                teamId = value
                if (!projectsFor(teamId).some((project) => project.id === projectId)) {
                  projectId = ""
                  projectMilestoneId = ""
                }
                changed.Fire()
              },
            }),
          ]),
          ui.row({ w: "full", align: "center", gap: 8 }, [
            ui.text(I18n.T("field.project"), { w: 70, color: "text-weak" }),
            ui.select({
              key: "new-project",
              label: I18n.T("field.project"),
              value: projectId || "none",
              options: [
                { value: "none", label: I18n.T("value.noProject") },
                ...projects.map(({ id, name }) => ({ value: id, label: name })),
              ],
              disabled: saving || !projects.length,
              onChange: ({ value }) => {
                const next = value && value !== "none" ? value : ""
                if (projectId !== next) projectMilestoneId = ""
                projectId = next
                changed.Fire()
              },
            }),
          ]),
          ...(projectId
            ? [
                ui.row({ w: "full", align: "center", gap: 8 }, [
                  ui.text(I18n.T("field.milestone"), { w: 70, color: "text-weak" }),
                  ui.select({
                    key: "new-milestone",
                    label: I18n.T("field.milestone"),
                    value: projectMilestoneId || "none",
                    options: [
                      { value: "none", label: I18n.T("value.noMilestone") },
                      ...milestones.map(({ id, name }) => ({ value: id, label: name })),
                    ],
                    disabled: saving || !milestones.length,
                    onChange: ({ value }) => {
                      projectMilestoneId = value && value !== "none" ? value : ""
                      changed.Fire()
                    },
                  }),
                ]),
              ]
            : []),
          ui.row({ w: "full", gap: 6, align: "center" }, [
            ui.spacer(),
            ui.button({
              key: "new-cancel",
              text: I18n.T("action.cancel"),
              variant: "ghost",
              disabled: saving,
              onPress: () => Dialog.Close(),
            }),
            ui.button({
              key: "new-create",
              text: I18n.T("new.create"),
              variant: "contrast",
              loading: saving,
              disabled: saving || !title.Text().trim() || !teamId,
              onPress: () => void submit(),
            }),
          ]),
        ])
      })
    },
  })

  return (scope?: TaskScope) => {
    if (saving) return
    const teams = workspace.visibleTeams().sort((a, b) => a.name.localeCompare(b.name))
    const team = scope && teams.find((team) => scope.project.teamIds.includes(team.id))
    teamId = team?.id ?? (teams.length === 1 ? teams[0]!.id : "")
    projectId = team && scope ? scope.project.id : ""
    projectMilestoneId = team ? scope?.milestone?.id ?? "" : ""
    title.SetText("")
    description.SetText("")
    changed.Fire()
    Dialog.Open(DIALOG)
  }
}
