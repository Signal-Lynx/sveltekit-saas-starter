import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { pathToFileURL, fileURLToPath } from "node:url"

const script = fileURLToPath(
  new URL("./vercel-postbuild-trim.mjs", import.meta.url),
)

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "website-trim-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const func = path.join(root, ".vercel/output/functions/index.func")
  const server = path.join(func, "vercel/path0/.svelte-kit/output/server")
  const assets = path.join(root, ".vercel/output/static/_app/immutable/assets")
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, value)
  }
  const run = () =>
    spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" })
  return { root, func, server, assets, write, run }
}

test("non-Vercel build remains a no-op", (t) => {
  const f = fixture(t)
  const result = f.run()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /no .vercel\/output\/functions found/)
})

test("CSS repair retains exact emitted stylesheet content", async (t) => {
  const f = fixture(t)
  const module = path.join(f.server, "stylesheets/app.css.js")
  const css = String.raw`.\32 class\:hover { content: "test"; }` + "\n"
  f.write(path.join(f.func, "package.json"), '{"type":"module"}')
  f.write(path.join(f.assets, "app.css"), css)
  f.write(
    module,
    "// app.css\nexport default function css(assets, base) { return `" +
      css +
      "`; }\n",
  )
  const result = f.run()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /patched=1/)
  assert.equal((await import(pathToFileURL(module).href)).default(), css)
  assert.ok(
    result.stdout.indexOf("stylesheet-patch:") <
      result.stdout.indexOf("AFTER trim and repair:"),
  )
  assert.doesNotMatch(result.stdout, /head=/)
})

test("second pass does not rewrite repaired module", (t) => {
  const f = fixture(t)
  const module = path.join(f.server, "app.css.js")
  f.write(path.join(f.assets, "app.css"), "body { color: red; }")
  f.write(
    module,
    "// app.css\nexport default function css() { return `body { color: red; }`; }\n",
  )
  assert.equal(f.run().status, 0)
  const after = fs.readFileSync(module)
  const result = f.run()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /patched=0/)
  assert.deepEqual(fs.readFileSync(module), after)
})

test("interpolated stylesheet modules are preserved", (t) => {
  const f = fixture(t)
  const module = path.join(f.server, "app.css.js")
  const content =
    "// app.css\nexport default function css(assets, base) { return `url(${base}/x)`; }\n"
  f.write(path.join(f.assets, "app.css"), "different content")
  f.write(module, content)
  const result = f.run()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /has-interpolation/)
  assert.equal(fs.readFileSync(module, "utf8"), content)
})

test("pruning retains Node and nested package dependencies", (t) => {
  const f = fixture(t)
  for (const name of [
    "uv",
    "python3",
    "rust",
    "node24",
    "node_modules/python-helper",
    "node_modules/uv",
  ]) {
    f.write(path.join(f.func, name, "file"), "data")
  }
  const result = f.run()
  assert.equal(result.status, 0, result.stderr)
  for (const name of ["uv", "python3", "rust"])
    assert.equal(fs.existsSync(path.join(f.func, name)), false)
  for (const name of [
    "node24",
    "node_modules/python-helper",
    "node_modules/uv",
  ])
    assert.equal(fs.existsSync(path.join(f.func, name)), true)
})

test("invalid server syntax still fails with filename", (t) => {
  const f = fixture(t)
  const module = path.join(f.server, "broken.js")
  f.write(module, "export const broken = ;")
  const result = f.run()
  assert.equal(result.status, 1)
  assert.match(result.stderr, /syntax-scan FAILED/)
  assert.match(result.stderr, /broken\.js/)
})

test("unrepairable invalid CSS module still fails validation", (t) => {
  const f = fixture(t)
  const module = path.join(f.server, "missing.css.js")
  f.write(
    module,
    "// missing.css\nexport default function css() { return `" +
      String.raw`\32` +
      "`; }\n",
  )
  const result = f.run()
  assert.equal(result.status, 1)
  assert.match(result.stdout, /css-file-not-found/)
  assert.match(result.stderr, /missing\.css\.js/)
})
