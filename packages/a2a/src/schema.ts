export type Check<T> = (value: unknown, path: string) => T
export type JsonObject = { [key: string]: unknown }

// Paths name the offending field. The rejected value is never echoed.
export class InvalidField extends Error {
  constructor(readonly path: string) {
    super('INVALID_FIELD')
  }
}
function invalid(path: string): never {
  throw new InvalidField(path)
}
function when<T>(test: (value: unknown) => boolean): Check<T> {
  return (value, path) => (test(value) ? (value as T) : invalid(path))
}

export const text = when<string>((v) => typeof v === 'string' && v !== '')
export const content = when<string>((v) => typeof v === 'string')
export const base64 = when<string>(
  (v) => typeof v === 'string' && v.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(v),
)
export const flag = when<boolean>((v) => typeof v === 'boolean')
export const struct = when<JsonObject>(
  (v) => typeof v === 'object' && v !== null && !Array.isArray(v),
)
export const instant = when<string>(
  (v) =>
    typeof v === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?Z$/.test(v) &&
    !Number.isNaN(Date.parse(v)),
)
export const integer = (min: number, max = 2147483647) =>
  when<number>((v) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max)
export const oneOf = <const T extends readonly string[]>(values: T) =>
  when<T[number]>((v) => values.includes(v as string))

export function list<T>(item: Check<T>, min = 0): Check<T[]> {
  return (value, path) => {
    if (!Array.isArray(value) || value.length < min) return invalid(path)
    return value.map((entry, i) => item(entry, path + '[' + i + ']'))
  }
}
// ProtoJSON reads null as unset, and an unset string has the empty default.
export function optional<T>(check: Check<T>): Check<T | undefined> {
  return (value, path) =>
    value === undefined || value === null || value === '' ? undefined : check(value, path)
}

export type Shape = Record<string, Check<unknown>>
type Optional<S extends Shape> = {
  [K in keyof S]: undefined extends ReturnType<S[K]> ? K : never
}[keyof S]
export type Infer<S extends Shape> = {
  [K in Exclude<keyof S, Optional<S>>]: ReturnType<S[K]>
} & { [K in Optional<S>]?: Exclude<ReturnType<S[K]>, undefined> }

// Copy only declared fields so a newer peer cannot smuggle data past validation.
export function object<S extends Shape>(shape: S): Check<Infer<S>> {
  return (value, path) => {
    const source = struct(value, path)
    const result: JsonObject = {}
    for (const [key, check] of Object.entries(shape)) {
      const parsed = check(source[key], path + '.' + key)
      if (parsed !== undefined) result[key] = parsed
    }
    return result as Infer<S>
  }
}
export function union<S extends Shape>(shape: S): Check<Infer<S>> {
  const parse = object(shape)
  return (value, path) => {
    const result = parse(value, path)
    return Object.keys(result).length === 1 ? result : invalid(path)
  }
}
