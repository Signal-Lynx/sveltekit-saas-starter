// Offline release snapshot check. Not a substitute for npm audit or npm ci.
import { readFileSync } from "node:fs"
import { pathToFileURL } from "node:url"

// Minimum security-qualified versions; not a claim that later advisories are cleared.
export const candidateFloors = {
  tar: "8.1.2",
  minimatch: "11.0.9",
  glob: "14.0.6",
  nanoid: "3.3.20",
  "cross-spawn": "7.1.1",
}

function packageName(path) {
  return path.split("node_modules/").at(-1)
}

function atLeast(version, floor) {
  // Reject malformed and prerelease versions for this conservative snapshot check.
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\+[0-9A-Za-z.-]+)?$/.exec(version ?? "")
  if (!match) return false
  const actual = match.slice(1).map(Number)
  const minimum = floor.split(".").map(Number)
  for (let i = 0; i < 3; i++) {
    if (actual[i] !== minimum[i]) return actual[i] > minimum[i]
  }
  return true
}

export function inspectReleaseLock(manifest, lock) {
  const issues = []
  const inventory = []
  const packages = lock?.packages
  const root = packages?.[""]
  if (lock?.lockfileVersion !== 3 || !root) {
    return {
      issues: ["Expected npm lockfile v3 with a root package record"],
      inventory,
    }
  }
  for (const group of [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "engines",
  ]) {
    const wanted = manifest[group] ?? {}
    const locked = root[group] ?? {}
    for (const name of new Set([
      ...Object.keys(wanted),
      ...Object.keys(locked),
    ])) {
      if (wanted[name] !== locked[name]) {
        issues.push(`Root ${group}.${name}: manifest and lockfile differ`)
      }
    }
  }
  for (const [path, entry] of Object.entries(packages)) {
    if (!path) continue
    const name = packageName(path)
    if (!Object.hasOwn(candidateFloors, name)) continue
    const floor = candidateFloors[name]
    inventory.push({
      path,
      version: entry?.version ?? null,
      devOnly: entry?.dev === true,
      floor,
    })
    if (!atLeast(entry?.version, floor)) {
      issues.push(
        `${path}: ${entry?.version ?? "missing version"} below candidate floor ${floor} or not stable`,
      )
    }
  }
  // A removed dependency is not a failure. npm ci/audit validate the real graph.
  return { issues, inventory }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const manifest = JSON.parse(readFileSync("package.json", "utf8"))
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8"))
    const result = inspectReleaseLock(manifest, lock)
    console.log(
      JSON.stringify(
        {
          ...result,
          status: result.issues.length ? "HOLD" : "SNAPSHOT PASS",
          advisoryClearance: "NOT EVALUATED",
        },
        null,
        2,
      ),
    )
    if (result.issues.length) process.exitCode = 1
  } catch (error) {
    console.error("Cannot inspect release lockfile:", error.message)
    process.exitCode = 1
  }
}
