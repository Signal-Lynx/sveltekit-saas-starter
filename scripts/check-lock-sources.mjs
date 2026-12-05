// Qualification-only check: registry downloads must have integrity; a declared
// bundled child is covered by its enclosing verified registry tarball.
function registryArtifact(entry) {
  return (
    typeof entry?.resolved === "string" &&
    entry.resolved.startsWith("https://registry.npmjs.org/") &&
    typeof entry.integrity === "string" &&
    entry.integrity.trim().length > 0 &&
    entry.link !== true
  )
}

export function inspectLockSources(lock) {
  const unexpected = []
  const bundled = []
  const packages = lock?.packages
  if (
    lock?.lockfileVersion !== 3 ||
    !packages ||
    !Object.hasOwn(packages, "")
  ) {
    return {
      unexpected: ["Expected npm lockfile v3 with root record"],
      bundled,
    }
  }
  for (const [path, entry] of Object.entries(packages)) {
    if (!path) continue
    if (entry?.inBundle !== true && registryArtifact(entry)) continue
    // npm records bundled direct children without independent resolved/integrity.
    // Only accept when the actual immediate parent lists that child in its
    // bundleDependencies/bundledDependencies and has its own registry integrity.
    const marker = path.lastIndexOf("/node_modules/")
    const parentPath = marker > 0 ? path.slice(0, marker) : ""
    const name = marker > 0 ? path.slice(marker + "/node_modules/".length) : ""
    const parent =
      parentPath && Object.hasOwn(packages, parentPath)
        ? packages[parentPath]
        : null
    const declared = parent?.bundleDependencies ?? parent?.bundledDependencies
    if (
      entry?.inBundle === true &&
      entry.link !== true &&
      !Object.hasOwn(entry, "resolved") &&
      !Object.hasOwn(entry, "integrity") &&
      parent?.inBundle !== true &&
      registryArtifact(parent) &&
      Array.isArray(declared) &&
      declared.includes(name) &&
      typeof entry.version === "string" &&
      entry.version.length > 0
    ) {
      bundled.push({ path, parent: parentPath })
    } else {
      unexpected.push(path)
    }
  }
  return { unexpected, bundled }
}
