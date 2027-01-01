import { expect, test } from "bun:test"
import type { Project, Team } from "../gui/linear"
import { linkProjects } from "../gui/links"

const teams = ["Design", "Engineering"].map((name) => ({ id: name, name }) as Team)
const local = { name: "my-project", directory: "/work/my-project" }
const project = (id: string, name: string, fields: Partial<Project> = {}): Project => ({
  id, name, description: "", status: "started", teamIds: ["Design"], teamsComplete: true, color: "#123456", ...fields,
})

test("suggests all equivalent names before longer matches, once per Linear project", () => {
  const projects = [
    project("internal", "Internal My Project"),
    project("api", "myProject API"),
    project("spaced", "MY  PROJECT", { teamIds: ["Engineering", "Design"] }),
    project("camel", "myProject"),
    project("dash", "My-Project"),
    project("other", "My Projector"),
  ]
  for (const name of ["my-project", "myProject", "My Project", "MY PROJECT"]) {
    const { suggested, others } = linkProjects({ name, directory: "/work/repo" }, { projects, teams })
    const ids = suggested.map((item) => item.project.id)
    expect(ids.slice(0, 3).sort()).toEqual(["camel", "dash", "spaced"])
    expect(ids.slice(3)).toEqual(["api", "internal"])
    expect(suggested.find((item) => item.project.id === "spaced")?.teams).toEqual(["Design", "Engineering"])
    expect(others.map((entry) => entry.projects.map((item) => item.id))).toEqual([["other"]])
  }
})

test("a new match appears on reopening without displacing a manual link or reviving closed alternatives", () => {
  const manual = project("manual", "Other", { status: "completed" })
  const projects = [manual, project("closed", "My Project", { status: "canceled" })]
  expect(linkProjects(local, { projects, teams }, manual.id).suggested).toEqual([])
  const added = project("new", "My Project")
  const { suggested, others } = linkProjects(local, { projects: [...projects, added], teams }, manual.id)
  expect(suggested.map((item) => item.project)).toEqual([added])
  expect(others.flatMap((entry) => entry.projects)).toEqual([manual])
})

test("prefers the display name to an equally good folder match and ignores empty names and parent folders", () => {
  const projects = [project("folder", "My Project"), project("parent", "Work"), project("name", "Website")]
  const { suggested } = linkProjects({ name: "Website", directory: "C:\\Work\\myProject\\" }, { projects, teams })
  expect(suggested.map((item) => item.project.id)).toEqual(["name", "folder"])
  expect(linkProjects({ name: "--", directory: "/" }, { projects, teams }).suggested).toEqual([])
})

test("also recognizes a qualified repository name without matching fragments", () => {
  const projects = [project("base", "My Project"), project("short", "My"), project("fragment", "Projector")]
  const { suggested } = linkProjects({ name: "myProjectAPI", directory: "/work/my-project-api" }, { projects, teams })
  expect(suggested.map((item) => item.project.id)).toEqual(["base"])
})
