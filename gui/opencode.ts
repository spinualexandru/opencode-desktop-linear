import { modelKey, readModels } from "./models"
import type { Model, RawModel, RawProvider } from "./models"
import { decay } from "./tasks"

/** Sessions read to tell how much each project is used: the newest of each server. */
const SESSION_LIMIT = 300

export interface OpenCodeProject {
  /** Its server and id. */
  readonly key: string
  readonly name: string
  readonly directory: string
  readonly serverKey: string
  /** The server it is on, when there are several. */
  readonly server: string | null
  readonly active: number
}

interface RawProject {
  readonly id: string
  readonly name?: string
  readonly canonical: string
  readonly time: { readonly active: number; readonly archived?: number }
}

interface RawSession {
  readonly projectID?: string
  readonly parentID?: string
  readonly time: { readonly updated: number }
}

export interface ModelCatalog {
  readonly models: readonly Model[]
  /** The key of the model a new session gets. */
  readonly initial: string | null
}

/** A refused request. The app gives its status only in the text of the error. */
export class ServerError extends Error {
  readonly status: number

  constructor(reply: ServerResponse) {
    const text = reply.error ?? ""
    const status = reply.status || Number(text.match(/http status: (\d+)$/)?.[1] ?? 0)
    // "GET /api/session/x: Session not found: http status: 404"
    const reason = text.replace(/^[A-Z]+ \/\S*: /, "").replace(/:? ?http status: \d+$/, "")
    super(reason || (status ? `OpenCode answered with status ${status}.` : "OpenCode did not answer."))
    this.status = status
  }
}

export const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path

// OpenCode's own projects, and how much each one is used.
export function createOpenCode(ctx: WindowContext, activity: StoreValue<Record<string, number>>) {
  const Server = ctx.GetService("Server")
  const Servers = ctx.GetService("Servers")
  const System = ctx.GetService("System")

  const changed = ctx.CreateSignal<[]>()
  let projects: readonly OpenCodeProject[] = []
  let error = ""
  let isLoaded = false

  /** Resolves with what the server answered, which is nothing for some requests. */
  const request = async <T>(
    method: HttpMethod,
    path: string,
    server: string,
    options: { readonly body?: unknown; readonly directory?: string } = {},
  ): Promise<T | undefined> => {
    const { body, directory } = options
    const reply = await Server.RequestAsync<T>(method, path, body, {
      server,
      ...(directory ? { directory } : {}),
    })
    if (!reply.ok) throw new ServerError(reply)
    return reply.json
  }

  const read = async <T>(path: string, server: string, directory?: string): Promise<T> => {
    const json = await request<T>("GET", path, server, directory ? { directory } : {})
    if (!json) throw new Error("OpenCode answered with something this plugin cannot read.")
    return json
  }

  /** The models a project can use. Its config can add some or turn some off. */
  const models = async ({ serverKey, directory }: OpenCodeProject): Promise<ModelCatalog> => {
    const [listed, providers, initial] = await Promise.all([
      read<{ readonly data: readonly RawModel[] }>("/api/model", serverKey, directory),
      read<{ readonly data: readonly RawProvider[] }>("/api/provider", serverKey, directory),
      read<{ readonly data?: RawModel | null }>("/api/model/default", serverKey, directory).catch(() => null),
    ])
    return {
      models: readModels(listed.data, providers.data, System.Now()),
      initial: initial?.data ? modelKey(initial.data.providerID, initial.data.id) : null,
    }
  }

  const refresh = async () => {
    const servers = Servers.List().filter((server) => server.state === "ready")
    const now = System.Now()
    const scores: Record<string, number> = {}
    const found: OpenCodeProject[] = []
    let failure = ""
    await Promise.all(
      servers.map(async (server) => {
        const keyOf = (id: string) => `${server.key}/${id}`
        try {
          const [listed, sessions] = await Promise.all([
            read<readonly RawProject[]>("/api/project", server.key),
            read<{ readonly data: readonly RawSession[] }>(`/api/session?limit=${SESSION_LIMIT}`, server.key),
          ])
          for (const project of listed) {
            if (project.time.archived) continue
            found.push({
              key: keyOf(project.id),
              name: project.name || baseName(project.canonical),
              directory: project.canonical,
              serverKey: server.key,
              server: servers.length > 1 ? server.name : null,
              active: project.time.active,
            })
          }
          for (const session of sessions.data) {
            // A subagent's session is part of the one that started it.
            if (!session.projectID || session.parentID) continue
            const key = keyOf(session.projectID)
            scores[key] = (scores[key] ?? 0) + decay(session.time.updated, now)
          }
        } catch (reason) {
          failure = reason instanceof Error ? reason.message : String(reason)
          console.warn(`The projects of ${server.name} could not be read.`, failure)
        }
      }),
    )
    error = failure
    isLoaded ||= servers.length > 0
    projects = found.sort((a, b) => b.active - a.active)
    // A server that is away keeps the score it had.
    if (Object.keys(scores).length > 0) activity.Set({ ...activity.Get(), ...scores })
    changed.Fire()
  }

  return {
    changed,
    request,
    models,
    refresh: () => void task.spawn(refresh),
    projects: () => projects,
    isLoaded: () => isLoaded,
    error: () => error,
  }
}

export type OpenCode = ReturnType<typeof createOpenCode>
