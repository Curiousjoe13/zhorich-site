// Quartz's selfHosted font emitter fetches the same Google Fonts files on every
// build. Only cache these two public font hosts in the local, ignored build cache.
import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
const directory = ".quartz-cache/font-responses"
await mkdir(directory, { recursive: true })
const request = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input.url ?? input)
  const font = ["fonts.googleapis.com", "fonts.gstatic.com"].includes(url.hostname)
  const file = directory + "/" + createHash("sha256").update(url.href).digest("hex")
  if (font) {
    try {
      return new Response(await readFile(file))
    } catch (e) {
      if (e.code !== "ENOENT") throw e
    }
  }
  if (process.env.QUARTZ_OFFLINE === "1")
    throw Error("Offline build: no cached response for " + url.hostname)
  const response = await request(input, init)
  if (font && response.ok) await writeFile(file, Buffer.from(await response.clone().arrayBuffer()))
  return response
}
