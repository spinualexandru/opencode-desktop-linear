// The Linear API: queries, and the plain records the rest of the plugin works with.

export const LINEAR_API = "https://api.linear.app/graphql"
/**
 * Where requests go. A mock server on this computer can take Linear's place, and nothing else can: options also come
 * from the `opencode.json` of whatever project is open, which must not be able to send the API key somewhere.
 */
export const apiUrlFrom = (option: unknown) =>
  typeof option === "string" && /^http:\/\/(127\.0\.0\.1|localhost):\d+(\/[\w/-]*)?$/.test(option) ? option : LINEAR_API
export const API_KEY_PAGE = "https://linear.app/settings/account/security"

const PAGE_SIZE = 100
/** Pages of issues one sync reads at most: 5,000 issues. */
const MAX_ISSUE_PAGES = 50
/** How long a finished task stays in the list. */
const DONE_WINDOW = "-P14D"

export type StateType = "triage" | "backlog" | "unstarted" | "started" | "completed" | "canceled" | "duplicate"

export interface Viewer {
  readonly id: string
  readonly name: string
  readonly organization: string
  readonly organizationId: string
}

export interface Team {
  readonly id: string
  readonly name: string
  readonly key: string
  readonly parentId: string | null
  readonly estimation: string
  readonly estimateZero: boolean
  readonly estimateExtended: boolean
}

export interface State {
  readonly id: string
  readonly name: string
  readonly type: StateType
  readonly color: string
  readonly position: number
  readonly teamId: string
}

export interface Label {
  readonly id: string
  readonly name: string
  readonly color: string
  readonly teamId: string | null
  readonly parentId: string | null
  readonly isGroup: boolean
  /** A group that allows several of its labels on one task. */
  readonly isMulti: boolean
}

export interface User {
  readonly id: string
  readonly name: string
}

export interface Project {
  readonly id: string
  readonly name: string
  readonly color: string
  readonly status: string
  readonly teamIds: readonly string[]
}

export interface Issue {
  readonly id: string
  readonly identifier: string
  readonly title: string
  readonly url: string
  /** 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
  readonly priority: number
  readonly estimate: number | null
  /** `YYYY-MM-DD`. */
  readonly dueDate: string | null
  readonly createdAt: string
  readonly updatedAt: string
  readonly stateId: string
  readonly teamId: string
  readonly projectId: string | null
  readonly assigneeId: string | null
  readonly labelIds: readonly string[]
}

/** What the user can change. `null` clears a field. */
export interface IssuePatch {
  readonly title?: string
  readonly description?: string
  readonly priority?: number
  readonly estimate?: number | null
  readonly dueDate?: string | null
  readonly stateId?: string
  readonly projectId?: string | null
  readonly assigneeId?: string | null
  readonly labelIds?: readonly string[]
}

export interface Catalog {
  readonly viewer: Viewer
  readonly teams: readonly Team[]
  readonly states: readonly State[]
  readonly labels: readonly Label[]
  readonly users: readonly User[]
  readonly projects: readonly Project[]
}

export type FailureKind = "auth" | "rate-limit" | "network" | "api"

export class LinearError extends Error {
  readonly kind: FailureKind
  constructor(kind: FailureKind, message: string) {
    super(message)
    this.name = "LinearError"
    this.kind = kind
  }
}

const ISSUE_FIELDS = `
  id identifier title url priority estimate dueDate createdAt updatedAt archivedAt trashed labelIds
  state { id } team { id } project { id } assignee { id }
`

const page = (name: string, args: string, fields: string) => `
  query ${name}($after: String) {
    ${args.replace("(", `(first: ${PAGE_SIZE}, after: $after`)} {
      nodes { ${fields} }
      pageInfo { hasNextPage endCursor }
    }
  }`

export const QUERIES = {
  viewer: `query Viewer { viewer { id displayName } organization { id name } }`,
  teams: page(
    "Teams",
    "teams()",
    "id name key parent { id } issueEstimationType issueEstimationAllowZero issueEstimationExtended",
  ),
  states: page("States", "workflowStates()", "id name type color position team { id }"),
  labels: page("Labels", "issueLabels()", "id name color isGroup groupType team { id } parent { id }"),
  users: page("Users", "users()", "id displayName active isAssignable"),
  projects: page("Projects", "projects()", "id name color status { type } teams(first: 20) { nodes { id } }"),
  issues: `
    query Issues($after: String, $filter: IssueFilter, $archived: Boolean) {
      issues(first: ${PAGE_SIZE}, after: $after, filter: $filter, includeArchived: $archived, orderBy: updatedAt) {
        nodes { ${ISSUE_FIELDS} }
        pageInfo { hasNextPage endCursor }
      }
    }`,
  issue: `query Issue($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} description } }`,
  update: `
    mutation Update($id: String!, $input: IssueUpdateInput!) {
      issueUpdate(id: $id, input: $input) { success issue { ${ISSUE_FIELDS} description } }
    }`,
} as const

interface Ref {
  readonly id: string
}

interface RawIssue extends Omit<Issue, "stateId" | "teamId" | "projectId" | "assigneeId"> {
  readonly archivedAt: string | null
  readonly trashed: boolean | null
  readonly state: Ref
  readonly team: Ref
  readonly project: Ref | null
  readonly assignee: Ref | null
}

interface Connection<T> {
  readonly nodes: readonly T[]
  readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null }
}

const toIssue = (raw: RawIssue): Issue => ({
  id: raw.id,
  identifier: raw.identifier,
  title: raw.title,
  url: raw.url,
  priority: raw.priority,
  estimate: raw.estimate ?? null,
  dueDate: raw.dueDate ?? null,
  createdAt: raw.createdAt,
  updatedAt: raw.updatedAt,
  stateId: raw.state.id,
  teamId: raw.team.id,
  projectId: raw.project?.id ?? null,
  assigneeId: raw.assignee?.id ?? null,
  labelIds: raw.labelIds,
})

export interface Reply {
  readonly status: number
  readonly json?: any
  readonly error?: string
}

/** Sends one GraphQL request. The host's `Http` in the app, a stub in tests. */
export type Send = (body: { query: string; variables: Record<string, unknown> }) => Promise<Reply>

export interface IssueQuery {
  /** Teams to leave out. */
  readonly hiddenTeams: readonly string[]
  /** Only what changed at or after this time, archived and deleted tasks included. */
  readonly since?: string
}

export function createLinear(send: Send) {
  const request = async (query: string, variables: Record<string, unknown> = {}): Promise<any> => {
    const reply = await send({ query, variables })
    if (reply.status === 0) throw new LinearError("network", reply.error || "Linear could not be reached.")
    const failure = reply.json?.errors?.[0]
    const code = failure?.extensions?.code
    const message = failure?.extensions?.userPresentableMessage || failure?.message
    if (reply.status === 401 || code === "AUTHENTICATION_ERROR")
      throw new LinearError("auth", "Linear did not accept the API key.")
    if (reply.status === 429 || code === "RATELIMITED")
      throw new LinearError("rate-limit", "Linear's request limit was reached. Syncing resumes in a few minutes.")
    if (failure || !reply.json?.data)
      throw new LinearError("api", message || reply.error || `Linear answered with status ${reply.status}.`)
    return reply.json.data
  }

  const pages = async <T>(query: string, field: string, variables = {}, maxPages = 100) => {
    const nodes: T[] = []
    let after: string | null = null
    for (let count = 0; count < maxPages; count++) {
      const data = await request(query, { ...variables, after })
      const connection: Connection<T> = data[field]
      nodes.push(...connection.nodes)
      if (!connection.pageInfo.hasNextPage) return { nodes, complete: true }
      after = connection.pageInfo.endCursor
    }
    return { nodes, complete: false }
  }

  const viewer = async (): Promise<Viewer> => {
    const data = await request(QUERIES.viewer)
    return {
      id: data.viewer.id,
      name: data.viewer.displayName,
      organization: data.organization.name,
      organizationId: data.organization.id,
    }
  }

  return {
    viewer,

    async catalog(): Promise<Catalog> {
      const [who, teams, states, labels, users, projects] = await Promise.all([
        viewer(),
        pages<any>(QUERIES.teams, "teams"),
        pages<any>(QUERIES.states, "workflowStates"),
        pages<any>(QUERIES.labels, "issueLabels"),
        pages<any>(QUERIES.users, "users"),
        pages<any>(QUERIES.projects, "projects"),
      ])
      return {
        viewer: who,
        teams: teams.nodes.map((team) => ({
          id: team.id,
          name: team.name,
          key: team.key,
          parentId: team.parent?.id ?? null,
          estimation: team.issueEstimationType,
          estimateZero: team.issueEstimationAllowZero,
          estimateExtended: team.issueEstimationExtended,
        })),
        states: states.nodes.map(({ team, ...state }) => ({ ...state, teamId: team.id })),
        labels: labels.nodes.map((label) => ({
          id: label.id,
          name: label.name,
          color: label.color,
          teamId: label.team?.id ?? null,
          parentId: label.parent?.id ?? null,
          isGroup: label.isGroup,
          isMulti: label.groupType === "multiSelect",
        })),
        users: users.nodes
          .filter((user) => user.active && user.isAssignable)
          .map((user) => ({ id: user.id, name: user.displayName })),
        projects: projects.nodes.map((project) => ({
          id: project.id,
          name: project.name,
          color: project.color,
          status: project.status.type,
          teamIds: project.teams.nodes.map((team: Ref) => team.id),
        })),
      }
    },

    /** Open tasks and recently finished ones, or with `since` only what changed. */
    async issues({ hiddenTeams, since }: IssueQuery) {
      const filter = {
        ...(hiddenTeams.length > 0 ? { team: { id: { nin: hiddenTeams } } } : {}),
        ...(since
          ? { updatedAt: { gte: since } }
          : {
              or: [
                { state: { type: { nin: ["completed", "canceled", "duplicate"] } } },
                { completedAt: { gte: DONE_WINDOW } },
                { canceledAt: { gte: DONE_WINDOW } },
              ],
            }),
      }
      const { nodes, complete } = await pages<RawIssue>(
        QUERIES.issues,
        "issues",
        { filter, archived: since !== undefined },
        MAX_ISSUE_PAGES,
      )
      const isGone = (raw: RawIssue) => raw.archivedAt !== null || raw.trashed === true
      return {
        issues: nodes.filter((raw) => !isGone(raw)).map(toIssue),
        gone: nodes.filter(isGone).map((raw) => raw.id),
        complete,
      }
    },

    async issue(id: string) {
      const { issue } = await request(QUERIES.issue, { id })
      return { issue: toIssue(issue), description: (issue.description ?? "") as string }
    },

    async update(id: string, input: IssuePatch) {
      const { issueUpdate } = await request(QUERIES.update, { id, input })
      if (!issueUpdate.success || !issueUpdate.issue) throw new LinearError("api", "Linear did not save the change.")
      return { issue: toIssue(issueUpdate.issue), description: (issueUpdate.issue.description ?? "") as string }
    },
  }
}

export type Linear = ReturnType<typeof createLinear>
