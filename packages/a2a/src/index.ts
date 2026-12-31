import type { Task } from './model.js'
import type { TaskStore } from './tasks.js'

export * from './model.js'
export { InvalidField, type JsonObject } from './schema.js'
export { A2AError, type Reason } from './errors.js'
export { createTasks } from './tasks.js'
export type { Execution, Executor, TaskOptions, TaskService, TaskStore, Update } from './tasks.js'
export * from './rpc.js'
export * from './client.js'
export * from './http.js'

/** Tasks are lost on restart. Hosts that promise more supply their own store. */
export function memoryTasks(): TaskStore {
  const all = new Map<string, Map<string, Task>>()
  const mine = (principal: string) => [...(all.get(principal)?.values() ?? [])]
  return {
    load: (principal, id) => structuredClone(all.get(principal)?.get(id)),
    find: (principal, messageId) =>
      structuredClone(
        mine(principal).filter(({ history }) =>
          history!.some((m) => m.role === 'ROLE_USER' && m.messageId === messageId),
        ),
      ),
    save(principal, task) {
      if (!all.has(principal)) all.set(principal, new Map())
      all.get(principal)!.set(task.id, structuredClone(task))
    },
    list: (principal) => structuredClone(mine(principal)),
  }
}
