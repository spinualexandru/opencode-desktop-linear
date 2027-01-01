import { avatar, dot, priorityIcon, projectMark, stateIcon } from "./bits"
import type { Issue } from "./linear"
import type { Choice, Picker } from "./picker"
import { dueChoices, estimateLabel, estimateValues, parseDay, projectsByTeam, teamLabels, toggleLabel } from "./tasks"
import type { Workspace } from "./workspace"

const NONE = "none"
const PRIORITIES = [0, 1, 2, 3, 4]

// The picker of each field of a task. Every pick is saved right away.
export function createFields(ctx: WindowContext, workspace: Workspace, picker: Picker) {
  const I18n = ctx.GetService("I18n")
  const System = ctx.GetService("System")

  const none = (label: string): Choice => ({ id: NONE, label })
  const dayText = (day: string) => I18n.Date(Date.parse(`${day}T12:00:00`), "monthDayYear")

  return {
    dayText,
    priorityText: (priority: number) => I18n.T(`priority.${priority}`),

    status(issue: Issue, anchor: string) {
      const states = workspace
        .catalog()
        .states.filter((state) => state.teamId === issue.teamId)
        .sort((a, b) => a.position - b.position)
      picker.open({
        anchor,
        placeholder: I18n.T("pick.status"),
        selected: [issue.stateId],
        sections: [
          { choices: states.map((state) => ({ id: state.id, label: state.name, icon: () => stateIcon(state) })) },
        ],
        onPick: (stateId) => {
          if (stateId !== issue.stateId) void workspace.update(issue.id, { stateId })
        },
      })
    },

    priority(issue: Issue, anchor: string) {
      picker.open({
        anchor,
        placeholder: I18n.T("pick.priority"),
        selected: [String(issue.priority)],
        sections: [
          {
            choices: PRIORITIES.map((priority) => ({
              id: String(priority),
              label: I18n.T(`priority.${priority}`),
              icon: () => priorityIcon(priority),
            })),
          },
        ],
        onPick: (id) => {
          if (Number(id) !== issue.priority) void workspace.update(issue.id, { priority: Number(id) })
        },
      })
    },

    assignee(issue: Issue, anchor: string) {
      const status = workspace.status()
      const me = status.tag === "connected" ? status.viewer.id : ""
      const users = [...workspace.catalog().users].sort(
        (a, b) => Number(b.id === me) - Number(a.id === me) || a.name.localeCompare(b.name),
      )
      picker.open({
        anchor,
        placeholder: I18n.T("pick.assignee"),
        selected: [issue.assigneeId ?? NONE],
        sections: [
          {
            choices: [
              { ...none(I18n.T("value.unassigned")), icon: () => avatar(undefined) },
              ...users.map((user) => ({
                id: user.id,
                label: user.name,
                icon: () => avatar(user, 16),
                ...(user.id === me ? { detail: I18n.T("value.you") } : {}),
              })),
            ],
          },
        ],
        onPick: (id) => {
          const assigneeId = id === NONE ? null : id
          if (assigneeId !== issue.assigneeId) void workspace.update(issue.id, { assigneeId })
        },
      })
    },

    labels(issue: Issue, anchor: string) {
      const available = teamLabels(workspace.catalog().labels, workspace.teams(), issue.teamId)
      const inGroup = (parentId: string | null) =>
        available
          .filter((label) => label.parentId === parentId)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((label) => ({ id: label.id, label: label.name, icon: () => dot(label.color) }))
      const groups = [...new Set(available.flatMap((label) => (label.parentId ? [label.parentId] : [])))]
      let current = issue.labelIds
      picker.open({
        anchor,
        placeholder: I18n.T("pick.labels"),
        selected: current,
        sections: [
          { choices: inGroup(null) },
          ...groups.map((id) => ({ title: workspace.label(id)?.name ?? "", choices: inGroup(id) })),
        ],
        onPick: (id) => {
          current = toggleLabel(current, id, workspace.labels())
          void workspace.update(issue.id, { labelIds: current })
          return current
        },
      })
    },

    project(issue: Issue, anchor: string) {
      const team = workspace.team(issue.teamId)
      const { projects } = workspace.catalog()
      const own = projectsByTeam(projects, team ? [team] : [], issue.projectId)
      picker.open({
        anchor,
        placeholder: I18n.T("pick.project"),
        selected: [issue.projectId ?? NONE],
        sections: [
          {
            choices: [
              { ...none(I18n.T("value.noProject")), icon: () => projectMark(undefined) },
              ...(own[0]?.projects ?? []).map((project) => ({
                id: project.id,
                label: project.name,
                icon: () => projectMark(project),
              })),
            ],
          },
        ],
        onPick: (id) => {
          const projectId = id === NONE ? null : id
          if (projectId !== issue.projectId) void workspace.update(issue.id, { projectId })
        },
      })
    },

    milestone(issue: Issue, anchor: string) {
      if (!issue.projectId) return
      const milestones = workspace.milestonesFor(issue.projectId)
      picker.open({
        anchor,
        placeholder: I18n.T("pick.milestone"),
        selected: [issue.projectMilestoneId ?? NONE],
        sections: [{
          choices: [
            none(I18n.T("value.noMilestone")),
            ...milestones.map(({ id, name, targetDate }) => ({
              id,
              label: name,
              ...(targetDate ? { detail: dayText(targetDate) } : {}),
            })),
          ],
        }],
        onPick: (id) => {
          if (workspace.issue(issue.id)?.projectId !== issue.projectId) return
          const projectMilestoneId = id === NONE ? null : id
          if (projectMilestoneId !== issue.projectMilestoneId) void workspace.update(issue.id, { projectMilestoneId })
        },
      })
    },

    hasEstimates: (issue: Issue) => estimateValues(workspace.team(issue.teamId)).length > 0,
    estimateText: (issue: Issue) =>
      issue.estimate === null
        ? I18n.T("value.noEstimate")
        : estimateLabel(workspace.team(issue.teamId), issue.estimate),

    estimate(issue: Issue, anchor: string) {
      const team = workspace.team(issue.teamId)
      picker.open({
        anchor,
        placeholder: I18n.T("pick.estimate"),
        selected: [issue.estimate === null ? NONE : String(issue.estimate)],
        sections: [
          {
            choices: [
              none(I18n.T("value.noEstimate")),
              ...estimateValues(team).map((value) => ({ id: String(value), label: estimateLabel(team, value) })),
            ],
          },
        ],
        onPick: (id) => {
          const estimate = id === NONE ? null : Number(id)
          if (estimate !== issue.estimate) void workspace.update(issue.id, { estimate })
        },
      })
    },

    due(issue: Issue, anchor: string) {
      picker.open({
        anchor,
        placeholder: I18n.T("pick.due"),
        selected: [issue.dueDate ?? NONE],
        sections: [
          {
            choices: [
              none(I18n.T("value.noDue")),
              ...dueChoices(new Date(System.Now())).map(({ id, day }) => ({
                id: day,
                label: I18n.T(`due.${id}`),
                detail: I18n.Date(Date.parse(`${day}T12:00:00`), "monthDay"),
              })),
            ],
          },
        ],
        typed: (text) => {
          const day = parseDay(text)
          return day ? { id: day, label: dayText(day) } : null
        },
        onPick: (id) => {
          const dueDate = id === NONE ? null : id
          if (dueDate !== issue.dueDate) void workspace.update(issue.id, { dueDate })
        },
      })
    },
  }
}

export type Fields = ReturnType<typeof createFields>
