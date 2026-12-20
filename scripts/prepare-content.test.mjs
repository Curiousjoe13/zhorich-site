import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { unified } from "unified"
import remarkParse from "remark-parse"
import { prepareContent } from "./prepare-content.mjs"

test("Lifted tabs keep the first heading with or without a blank line after the opener", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "quartz-tabs-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const note = join(dir, "welcome.md")
  for (const gap of ["", "\n"]) {
    const source = [
      ":::tab{type=lifted}",
      gap + "# Добро пожаловать!",
      "",
      "Приветствие",
      "",
      "---",
      "# Ссылки",
      "",
      "Социальные платформы",
      "",
      ":::",
    ].join("\r\n")
    await writeFile(note, source)
    await prepareContent(dir)
    const tree = unified()
      .use(remarkParse)
      .parse(await readFile(note, "utf8"))
    const titles = tree.children.filter((n) => n.type === "heading" && n.depth === 1)
    assert.deepEqual(
      titles.map((n) => n.children[0].value),
      ["Добро пожаловать!", "Ссылки"],
    )
  }
})
