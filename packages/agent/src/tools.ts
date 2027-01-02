import { bounded } from './deadline.js'
import { digest, type Body, type BodyStatus, type Scope, type Tool } from '@friday/protocol'
import { register } from './context.js'

export interface ToolContext {
  scope: Readonly<Scope>
  executionId: string
  operationId: string
  signal: AbortSignal
}
export interface HostTool extends Tool {
  execute(args: Record<string, string>, context: ToolContext): string | Promise<string>
  inspect?(executionId: string): Promise<BodyStatus>
}
export interface ToolProvider {
  name: string
  version: string
  tools: readonly HostTool[]
}

// One router per run. The runtime remains the sole dispatcher. Tools are
// selected by the manifest, while cancellations and receipts follow the
// original execution ID, even if grants later change.
export function routeTools(
  base: Body | undefined,
  catalog: Tool[],
  versions: Record<string, string>,
  providers: readonly ToolProvider[],
  timeout: number,
): Body {
  const alias = (name: string) => name.replaceAll('.', '_')
  const used = new Set([...catalog.map((t) => alias(t.name)), 'sandbox_exec'])
  const handlers = new Map<string, HostTool>()
  for (const provider of providers) {
    register(versions, 'tool', provider)
    for (const tool of provider.tools) {
      const { name, fields, optional, description, write, approval } = tool
      if (
        typeof name !== 'string' ||
        (description !== undefined && typeof description !== 'string') ||
        (tool.inspect !== undefined && typeof tool.inspect !== 'function')
      )
        throw Error('INVALID_HOST_TOOL')
      const key = alias(name)
      if (
        !/^[a-zA-Z0-9_-]{1,64}$/.test(key) ||
        used.has(key) ||
        typeof tool.execute !== 'function' ||
        typeof write !== 'boolean' ||
        typeof approval !== 'boolean' ||
        (write && !approval) ||
        !Array.isArray(fields) ||
        fields.some((f) => typeof f !== 'string') ||
        new Set(fields).size !== fields.length ||
        (optional !== undefined &&
          (!Array.isArray(optional) ||
            optional.some((f) => typeof f !== 'string' || !fields.includes(f)) ||
            new Set(optional).size !== optional.length))
      )
        throw Error('INVALID_HOST_TOOL')
      used.add(key)
      handlers.set(name, {
        ...tool,
        execute: tool.execute.bind(tool),
        inspect: tool.inspect?.bind(tool),
      })
      const entry: Tool = { name, fields: [...fields], description, write, approval }
      if (optional?.length) entry.optional = [...optional]
      catalog.push(entry)
    }
  }
  const owner = new Map<string, HostTool>()
  const completed = new Map<string, string>()
  const original = base?.id
  const id = 'router@1:' + digest([original, versions, catalog])
  return {
    get id() {
      return base?.id === original ? id : 'body_mismatch'
    },
    get revision() {
      return base?.revision
    },
    async capabilities(scope) {
      const names = base ? await base.capabilities(scope) : []
      if (base?.id !== original) throw Error('BODY_MISMATCH')
      return [...names, ...handlers.keys()]
    },
    async *execute(request, signal) {
      const { action, executionId, operationId, scope } = request
      const tool = handlers.get(action.name)
      if (!tool) {
        yield* base!.execute({ ...request, bodyId: original! }, signal)
        return
      }
      owner.set(executionId, tool)
      const result = await bounded(timeout, signal, async (child) => {
        const result = await tool.execute(action.args, {
          scope,
          executionId,
          operationId,
          signal: child,
        })
        if (typeof result !== 'string') throw Error('INVALID_TOOL_RESULT')
        completed.set(executionId, result)
        return result
      })
      yield { type: 'completed', executionId, result }
    },
    async cancel(executionId) {
      // Local handlers receive the runtime signal directly.
      if (!owner.has(executionId)) await base!.cancel(executionId)
    },
    async inspect(executionId) {
      const tool = owner.get(executionId)
      if (!tool) return base!.inspect(executionId)
      const result = completed.get(executionId)
      if (result !== undefined) return { status: 'completed', executionId, result }
      return bounded<BodyStatus>(
        timeout,
        undefined,
        () => tool.inspect?.(executionId) ?? { status: 'unknown', executionId },
      )
    },
  }
}
