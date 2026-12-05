/** The credential-free launcher uses reserved, deliberately unreachable URLs. */
export function isLocalPlaceholder(
  dev: boolean,
  url: string | undefined,
  provider: "supabase" | "r2",
): boolean {
  return dev && url === `https://${provider}.localhost.invalid`
}

/** Bound only optional read operations, not mutations or authorization. */
export async function readWithinBudget<T>(
  read: (signal: AbortSignal) => PromiseLike<T>,
  budgetMs: number,
): Promise<T | undefined> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const deadline = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        resolve(undefined)
        controller.abort()
      }, budgetMs)
    })
    return await Promise.race([
      Promise.resolve().then(() => read(controller.signal)),
      deadline,
    ])
  } finally {
    clearTimeout(timer)
  }
}
