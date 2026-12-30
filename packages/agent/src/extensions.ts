import { bounded } from './deadline.js'
import type { Scope } from '@friday/protocol'
import { register, type ContextProvider } from './context.js'
import type { ToolProvider } from './tools.js'

export interface Contributions {
  contextProviders?: readonly ContextProvider[]
  toolProviders?: readonly ToolProvider[]
}
export interface PluginBindings extends Contributions {
  dispose?(): void | Promise<void>
}
export interface Plugin {
  name: string
  version: string
  depends?: readonly string[]
  setup(scope: Readonly<Scope>, signal: AbortSignal): PluginBindings | Promise<PluginBindings>
}

// Validate the full graph before opening the first resource.
export function plan(extensions: readonly Plugin[], versions: Record<string, string>) {
  const byName = new Map<string, Plugin>()
  for (const extension of extensions) {
    register(versions, 'plugin', extension)
    byName.set(extension.name, extension)
  }
  const pending = new Set<string>()
  const ordered = new Set<Plugin>()
  function add(name: string) {
    const item = byName.get(name)
    if (!item || pending.has(name)) throw Error('EXTENSION_DEPENDENCY')
    if (ordered.has(item)) return
    pending.add(name)
    for (const dep of item.depends ?? []) add(dep)
    ordered.add(item)
    pending.delete(name)
  }
  for (const name of byName.keys()) add(name)
  return [...ordered].map((plugin) => ({ ...plugin, setup: plugin.setup.bind(plugin) }))
}

export function registry(timeout: number) {
  async function release(binding: PluginBindings) {
    try {
      await bounded(timeout, undefined, () => binding.dispose?.())
    } catch {
      // Cleanup must not replace the committed result or prevent other cleanup.
    }
  }

  const stack: PluginBindings[] = []
  async function close() {
    for (const binding of stack.splice(0).reverse()) await release(binding)
  }
  async function setup(extension: Plugin, scope: Scope, signal: AbortSignal) {
    const binding = await extension.setup({ ...scope }, signal)
    if (!binding || typeof binding !== 'object') throw Error()
    if (signal.aborted) {
      await release(binding)
      return
    }
    stack.push(binding)
    return binding
  }
  async function open(
    extensions: Plugin[],
    scope: Scope,
    signal: AbortSignal,
    contexts: ContextProvider[],
    tools: ToolProvider[],
  ) {
    for (const ext of extensions) {
      const binding = await bounded(timeout, signal, (child) => setup(ext, scope, child)).catch(
        () => {
          if (!signal.aborted) throw Error('EXTENSION_SETUP')
        },
      )
      if (!binding) return
      contexts.push(...(binding.contextProviders ?? []))
      tools.push(...(binding.toolProviders ?? []))
    }
  }
  return { open, close }
}
