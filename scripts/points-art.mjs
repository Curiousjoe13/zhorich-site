import { createHash } from "node:crypto"
import { readFile, writeFile, mkdir, rename, lstat } from "node:fs/promises"
import { join } from "node:path"
import sharp from "sharp"
import { normalize, searchSteam, steamGame, gridArtwork, download } from "./points-providers.mjs"

const layers = ["thumbnail", "background"]
const digest = (data) => createHash("sha256").update(data).digest("hex").slice(0, 24)
const slug = (hash) => hash + ".webp"
const day = 86400000
async function local(dir, name) {
  if (!/^[\p{L}\p{N}_. -]+\.(?:webp|png|jpe?g)$/iu.test(name))
    throw Error("Invalid local artwork name")
  const path = join(dir, name)
  const stat = await lstat(path)
  if (!stat.isFile() || stat.size > 12 * 1024 * 1024) throw Error("Invalid local artwork")
  return readFile(path)
}
async function optimize(data, layer) {
  const image = sharp(data, { limitInputPixels: 24000000, failOn: "warning" })
  const { format, width, height, pages } = await image.metadata()
  if (
    !["jpeg", "png", "webp"].includes(format) ||
    pages > 1 ||
    width < 200 ||
    width / height < (layer === "thumbnail" ? 1.5 : 1.25) ||
    width / height > 6
  )
    throw Error("Expected a horizontal JPG/PNG/WebP")
  const target = Math.min(width, layer === "thumbnail" ? 460 : 1280)
  return image
    .resize({
      width: target,
      height: layer === "background" ? Math.round(target / 3.1) : undefined,
      withoutEnlargement: true,
    })
    .webp({ quality: layer === "thumbnail" ? 88 : 82 })
    .toBuffer()
}
export async function syncArtwork(
  names,
  { root = "game-art", output = "public", offline = false, refresh = false } = {},
) {
  const cache = join(root, "cache"),
    dir = join(output, "static", "points")
  await mkdir(cache, { recursive: true })
  await mkdir(dir, { recursive: true })
  const manifest = join(cache, "manifest.json")
  const old = await readFile(manifest, "utf8").catch((e) => {
    if (e.code !== "ENOENT") throw e
    return "{}"
  })
  const records = new Map(Object.entries(JSON.parse(old)))
  const overrides = new Map(
    Object.entries(JSON.parse(await readFile(join(root, "overrides.json"), "utf8"))).map(
      ([n, x]) => [normalize(n), x],
    ),
  )
  const result = new Map()
  const stats = { cached: 0, downloaded: 0, manual: 0, fallback: 0, ambiguous: 0 }
  for (const name of names) {
    const key = normalize(name)
    if (result.has(key)) continue
    const rule = overrides.get(key) ?? {}
    const signature = digest(JSON.stringify([rule.appId, rule.gridId, rule.alias]))
    const prev = records.get(key)
    const rec = prev?.signature === signature ? prev : { signature }
    const chosen = {}
    const art = {}
    const problems = []
    let changed = false
    const warn = (e) =>
      problems.push(
        e instanceof SyntaxError ? "Invalid provider response" : e.message.slice(0, 140),
      )
    for (const layer of layers) {
      if (Object.hasOwn(rule, layer)) {
        try {
          if (!rule[layer]) continue
          const file = await local(join(root, "manual"), rule[layer])
          art[layer] = await optimize(file, layer)
          chosen[layer] = { source: "manual", file: rule[layer], hash: digest(file) }
          stats.manual++
        } catch {
          problems.push("Invalid manual " + layer)
        }
      } else if (rec[layer]?.source && rec[layer].source !== "manual") {
        try {
          const file = await local(cache, rec[layer].file)
          if (slug(digest(file)) !== rec[layer].file) throw Error("Corrupt cache")
          art[layer] = file
          chosen[layer] = rec[layer]
        } catch {
          changed = true
        }
      } else if (rec[layer]?.source === "manual") changed = true
    }
    const wanted = layers.filter((layer) => !Object.hasOwn(rule, layer) && (refresh || !art[layer]))
    const lookup = rule.alias || name
    const canRetry =
      refresh ||
      changed ||
      !rec.checked ||
      Date.now() - Date.parse(rec.checked) > day ||
      (process.env.STEAMGRIDDB_KEY && !rec.gridChecked)
    if (wanted.length && !offline && canRetry) {
      try {
        const known = rule.appId ?? rec.appId
        if (rule.appId !== undefined && (!Number.isSafeInteger(rule.appId) || rule.appId <= 0))
          throw Error("Invalid AppID override")
        const match =
          known || rule.gridId
            ? { appId: known, language: rec.language }
            : await searchSteam(lookup)
        if (match.appId) {
          const game = await steamGame(match.appId, match.language)
          if (!rule.appId && normalize(game.name) !== normalize(lookup))
            throw Error("Steam title mismatch")
          Object.assign(rec, { appId: match.appId, storeName: game.name, language: match.language })
          delete rec.candidates
          for (const layer of wanted) {
            for (const url of game[layer].slice(0, 3)) {
              if (art[layer] && rec[layer]?.url === url && !refresh) break
              try {
                art[layer] = await optimize(await download(url), layer)
                chosen[layer] = { source: "Steam", url }
                stats.downloaded++
                break
              } catch (e) {
                warn(e)
                if (e.message.includes("429")) break
              }
            }
          }
        } else if (!rule.gridId) {
          rec.candidates = match.candidates
        }
      } catch (e) {
        warn(e)
      }
      if (process.env.STEAMGRIDDB_KEY && (rec.appId || rule.gridId)) {
        rec.gridChecked = true
        for (const layer of wanted.filter((l) => !art[l])) {
          try {
            const item = await gridArtwork({ gridId: rule.gridId, appId: rec.appId }, layer)
            if (item) {
              art[layer] = await optimize(await download(item.url), layer)
              chosen[layer] = { source: "SteamGridDB", ...item }
              stats.downloaded++
            }
          } catch (e) {
            warn(e)
          }
        }
      }
      changed = true
    }
    const urls = {}
    for (const layer of layers) {
      if (!art[layer]) {
        if (Object.hasOwn(rule, layer)) delete rec[layer]
        continue
      }
      const file = slug(digest(art[layer]))
      if (chosen[layer].source !== "manual") {
        if (!chosen[layer].file) {
          await writeFile(join(cache, file), art[layer])
          chosen[layer].file = file
        } else stats.cached++
      }
      if (JSON.stringify(rec[layer]) !== JSON.stringify(chosen[layer])) changed = true
      rec[layer] = chosen[layer]
      await writeFile(join(dir, file), art[layer])
      urls[layer] = "static/points/" + file
    }
    if (rec.candidates?.length) {
      stats.ambiguous++
      console.warn(
        name,
        "— confirm AppID:",
        rec.candidates.map((x) => x.id + " " + x.name).join(", "),
      )
    }
    const missing = layers.filter((l) => !art[l])
    const status = missing.length ? (rec.candidates?.length ? "ambiguous" : "fallback") : "ready"
    if (missing.length) {
      stats.fallback++
      console.warn(name, "— fallback:", missing.join(", "), offline ? "(offline)" : "")
    }
    if (problems.length) console.warn(name, [...new Set(problems)].join("; "))
    if (!offline && (changed || (!wanted.length && !rec.checked)))
      rec.checked = new Date().toISOString()
    rec.status = status
    records.set(key, rec)
    result.set(key, urls)
  }
  const json = JSON.stringify(Object.fromEntries(records), null, 2) + "\n"
  if (json !== old) {
    const temp = manifest + "." + process.pid
    await writeFile(temp, json)
    await rename(temp, manifest)
  }
  console.log("Points art:", stats)
  return { result, stats }
}
