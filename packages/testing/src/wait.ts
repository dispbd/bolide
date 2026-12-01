export interface WaitForOptions {
  /** Default 2000 ms. */
  timeout?: number
  /** Default 10 ms. */
  interval?: number
  /** Says what was awaited when it times out. */
  message?: string
}

/**
 * Resolves once `check` returns something truthy (and gives it back), or rejects after `timeout`. For things that
 * settle on their own: a synced row, a job that ran, a mail that went out.
 */
export async function waitFor<T>(check: () => T | Promise<T>, options: WaitForOptions = {}): Promise<NonNullable<T>> {
  const timeout = options.timeout ?? 2000
  const interval = options.interval ?? 10
  const end = Date.now() + timeout
  let last: unknown
  for (;;) {
    try {
      const value = await check()
      if (value) return value as NonNullable<T>
      last = undefined
    } catch (e) {
      last = e
    }
    if (Date.now() >= end) {
      const why = options.message ?? 'the condition'
      throw new Error(`waitFor: ${why} did not hold within ${timeout} ms${last ? `; last error: ${last instanceof Error ? last.message : String(last)}` : ''}`, { cause: last })
    }
    await new Promise((r) => setTimeout(r, interval))
  }
}
