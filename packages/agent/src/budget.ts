import { localize } from './notice.js'

/** Fractions of a budget consumed at which the model is reminded once. */
export const DEFAULT_BUDGET_THRESHOLDS: readonly number[] = [0.8, 0.9]

const MAX_TIMEOUT = 2147483647

export interface BudgetOptions {
  /** Maximum model decisions in one turn. */
  steps?: number
  /** Wall-clock limit for one turn in milliseconds. */
  timeMs?: number
  /** Maximum output tokens charged in one turn. */
  tokens?: number
  /** Ascending fractions in (0, 1). Defaults to [0.8, 0.9]. */
  thresholds?: readonly number[]
}

export interface BudgetLimits {
  steps: number
  tokens: number
  timeMs: number
  thresholds: readonly number[]
}

export interface BudgetState {
  step: number
  used: number
  reserved: number
}

export interface BudgetTracker {
  /** Returns one combined reminder when a threshold is first crossed. */
  check(state: BudgetState, request: string): string | undefined
}

function validCount(value: number) {
  return Number.isSafeInteger(value) && value >= 0
}

export function validateBudget(budget: BudgetOptions) {
  if (
    (budget.steps !== undefined && !validCount(budget.steps)) ||
    (budget.tokens !== undefined && !validCount(budget.tokens)) ||
    (budget.timeMs !== undefined &&
      (!Number.isSafeInteger(budget.timeMs) || budget.timeMs < 1 || budget.timeMs > MAX_TIMEOUT))
  )
    throw Error('INVALID_BUDGET')
  if (budget.thresholds === undefined) return
  if (!Array.isArray(budget.thresholds) || !budget.thresholds.length) throw Error('INVALID_BUDGET')
  let previous = 0
  for (const value of budget.thresholds) {
    if (!Number.isFinite(value) || value <= previous || value >= 1) throw Error('INVALID_BUDGET')
    previous = value
  }
}

function percent(consumed: number, limit: number) {
  return Math.min(100, Math.round((consumed / limit) * 100))
}

function reminder(
  kind: 'steps' | 'tokens' | 'time',
  consumed: number,
  limit: number,
  request: string,
) {
  const used = Math.min(consumed, limit)
  const left = Math.max(0, limit - consumed)
  const ratio = percent(consumed, limit)
  if (kind === 'steps')
    return localize(
      request,
      `预算提醒：步数已用 ${used}/${limit}（${ratio}%），还剩 ${left} 步。请尽快收尾并给出回答。`,
      `Budget reminder: ${used} of ${limit} steps used (${ratio}%), ${left} remaining. Finish your work and answer soon.`,
    )
  if (kind === 'tokens')
    return localize(
      request,
      `预算提醒：输出 token 预算已用或预留 ${used}/${limit}（${ratio}%），剩余 ${left}。请尽快收尾并给出简洁回答。`,
      `Budget reminder: ${used} of ${limit} tokens used or reserved (${ratio}%), ${left} remaining. Wrap up with a concise answer soon.`,
    )
  return localize(
    request,
    `预算提醒：本轮时间已用 ${(consumed / 1000).toFixed(1)} 秒，共 ${(limit / 1000).toFixed(1)} 秒（${ratio}%），还剩约 ${(left / 1000).toFixed(1)} 秒。请尽快收尾并给出回答。`,
    `Budget reminder: ${(consumed / 1000).toFixed(1)} of ${(limit / 1000).toFixed(1)} seconds used (${ratio}%), about ${(left / 1000).toFixed(1)} seconds remaining. Finish your work and answer soon.`,
  )
}

export function createBudget(limits: BudgetLimits, now: () => number = Date.now): BudgetTracker {
  const started = now()
  const fired = new Set<string>()
  return {
    check(state, request) {
      const entries: Array<[kind: 'steps' | 'tokens' | 'time', consumed: number, limit: number]> = [
        ['steps', state.step, limits.steps],
        ['tokens', state.used + state.reserved, limits.tokens],
        ['time', now() - started, limits.timeMs],
      ]
      const lines: string[] = []
      for (const [kind, consumed, limit] of entries) {
        if (limit <= 0) continue
        const crossed = limits.thresholds.filter(
          (threshold) => consumed / limit >= threshold && !fired.has(kind + ':' + threshold),
        )
        if (!crossed.length) continue
        for (const threshold of crossed) fired.add(kind + ':' + threshold)
        lines.push(reminder(kind, consumed, limit, request))
      }
      return lines.length ? lines.join('\n') : undefined
    },
  }
}
