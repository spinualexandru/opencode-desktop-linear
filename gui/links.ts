import type { Catalog, Project } from "./linear"
import { baseName } from "./opencode"
import type { OpenCodeProject } from "./opencode"
import { projectsByTeam } from "./tasks"

const words = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()

// Exact matches ignore word breaks. A repository or a Linear project can have an extra qualifier like "API".
function score(name: string, candidate: string) {
  if (!name || !candidate) return 0
  if (name.replace(/ /g, "") === candidate.replace(/ /g, "")) return 3
  const [short, long] = name.length < candidate.length ? [name, candidate] : [candidate, name]
  if (short.length < 3) return 0
  if (long.startsWith(`${short} `)) return 2
  return ` ${long} `.includes(` ${short} `) ? 1 : 0
}

export function linkProjects(
  local: Pick<OpenCodeProject, "name" | "directory">,
  catalog: Pick<Catalog, "projects" | "teams">,
  linked?: string,
) {
  const name = words(local.name)
  const folder = words(baseName(local.directory))
  const groups = projectsByTeam(catalog.projects, catalog.teams, linked)
  const matches = new Map<string, { project: Project; teams: string[]; rank: number }>()
  for (const { team, projects } of groups) {
    for (const project of projects) {
      const candidate = words(project.name)
      // The display name wins a tie with the folder, but an exact folder match still beats a partial name.
      const rank = Math.max(score(name, candidate) * 2, score(folder, candidate) * 2 - 1)
      if (!rank) continue
      const match = matches.get(project.id)
      if (match) match.teams.push(team.name)
      else matches.set(project.id, { project, teams: [team.name], rank })
    }
  }
  const suggested = [...matches.values()].sort(
    (a, b) => b.rank - a.rank || a.project.name.localeCompare(b.project.name) || a.project.id.localeCompare(b.project.id),
  )
  const others = groups
    .map(({ team, projects }) => ({ team, projects: projects.filter((item) => !matches.has(item.id)) }))
    .filter((entry) => entry.projects.length > 0)
  return { suggested, others }
}
