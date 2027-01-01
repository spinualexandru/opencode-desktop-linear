import type { Milestone, Project } from "./linear"
import type { Workspace } from "./workspace"

export type Section = "projects" | "milestones"
export interface TaskScope {
  readonly project: Project
  readonly milestone?: Milestone
}

// Project keys double as the existing group pins in Tasks.
export const milestoneKey = (id: string) => `milestone:${id}`
export const sessionsKey = (projectId: string) => `sessions:${projectId}`
export const scopeKey = ({ project, milestone }: TaskScope) => milestone ? milestoneKey(milestone.id) : project.id
export const scopeLabel = ({ project, milestone }: TaskScope) =>
  milestone ? `${milestone.name} · ${project.name}` : project.name

const toggle = (store: StoreValue<string[]>, key: string) => {
  const keys = store.Get()
  store.Set(keys.includes(key) ? keys.filter((id) => id !== key) : [...keys, key])
}

export type Navigation = ReturnType<typeof createNavigation>

export function createNavigation(ctx: WindowContext, workspace: Workspace, hiddenTeams: StoreValue<string[]>) {
  const store = ctx.GetService("Store")
  const pinned = store.Value<string[]>("pinned", [])
  const hidden = store.Value<string[]>("sidebar-hidden", [])
  const expanded = store.Value<string[]>("sidebar-expanded", [])
  const changed = ctx.CreateSignal<[]>()
  let scope: TaskScope | undefined

  const select = (next?: TaskScope) => {
    scope = next
    changed.Fire()
  }

  // A shared project stays visible as long as one of its teams is enabled.
  const visibleProject = (project: Project) =>
    !project.teamIds.length || project.teamIds.some((id) => !hiddenTeams.Get().includes(id))

  workspace.changed.Connect(() => {
    if (!scope) return
    const project = workspace.project(scope.project.id)
    const milestone = scope.milestone && workspace.milestone(scope.milestone.id)
    if (!project || !visibleProject(project) || (scope.milestone && milestone?.projectId !== project.id)) {
      select()
      return
    }
    scope = { project, milestone }
  })

  const items = (section: Section) => {
    const catalog = workspace.catalog()
    const rows: TaskScope[] = section === "projects"
      ? catalog.projects.filter(visibleProject).map((project) => ({ project }))
      : catalog.milestones.flatMap((milestone) => {
          const project = workspace.project(milestone.projectId)
          return project && visibleProject(project) ? [{ project, milestone }] : []
        })
    const pins = new Set(pinned.Get())
    const omitted = new Set(hidden.Get())
    return rows.filter((row) => !omitted.has(scopeKey(row))).sort((a, b) =>
      Number(pins.has(scopeKey(b))) - Number(pins.has(scopeKey(a))) ||
      a.project.name.localeCompare(b.project.name) ||
      (a.milestone?.sortOrder ?? 0) - (b.milestone?.sortOrder ?? 0),
    )
  }

  return {
    changed,
    select,
    scope: () => scope,
    items,
    pinned,
    hidden,
    expanded,
    togglePin: (key: string) => toggle(pinned, key),
    toggleHidden: (key: string) => toggle(hidden, key),
    toggleSection: (section: Section) => toggle(expanded, section),
    toggleSessions: (projectId: string) => toggle(expanded, sessionsKey(projectId)),
  }
}
