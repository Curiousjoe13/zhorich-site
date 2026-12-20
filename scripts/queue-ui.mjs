// Runs after the tabs have selected the latest queue, split combined rows and
// renumbered them. Only enhance the rendered rows, never reconstruct the ledger.
export function setupQueue(table) {
  const article = table.closest("article[data-queue-art]")
  if (!article || table.tHead?.rows[0]?.cells.length !== 4 || !table.tBodies.length) return
  const panel = table.closest(".mixa-tab-panel")
  if (!panel) return
  const group = panel.closest(".mixa-tabs")
  const archive = panel.dataset.queue === "archive"
  const covers = JSON.parse(article.dataset.queueArt)
  const prefix = (document.body.dataset.basepath || "").replace(/\/$/, "")
  const el = (tag, cls, text) => {
    const node = document.createElement(tag)
    node.className = cls
    if (text !== undefined) node.textContent = text
    return node
  }
  const statuses = {
    "✅": ["done", "Пройдено", "✓"],
    "❌": ["drop", "Брошено", "×"],
    Смешанно: ["mixed", "Смешанно", "±"],
    "✅/❌": ["mixed", "Частично", "±"],
    "🕹": ["live", "В процессе", "▶"],
    "⏳": ["plan", "В планах", "◷"],
    "💰": ["points", "За баллы", "◆"],
    "📊": ["vote", "Голосование", "≡"],
  }
  const rows = [...table.tBodies[0].rows]
  if (!rows.length || rows.some((r) => r.cells.length !== 4)) return
  table.classList.add("queue-list")
  table.parentElement.classList.add("queue-wrap")
  group.classList.add("queue-tabs")
  if (archive) table.classList.add("queue-archive")
  // The original headings reference numbered queues that no longer exist in the DOM.
  const index = document.querySelector(".right.sidebar .toc-content")
  const buttonsToIndex = [...group.querySelectorAll(".mixa-tab-button:not([data-label])")]
  if (index && buttonsToIndex.length) {
    index.replaceChildren()
    index.classList.add("queue-index")
  }
  for (const b of buttonsToIndex) {
    const title = b.textContent.trim()
    const short = /Souls-Like/i.test(title)
      ? "Souls-like"
      : /кооперативных/i.test(title)
        ? "Кооп"
        : title === "В процессе"
          ? "Сейчас"
          : title
    b.dataset.label = short
    b.setAttribute("aria-label", title)
    if (!index) continue
    const target = document.getElementById(b.getAttribute("aria-controls"))
    const item = el("li", "")
    const jump = el("button", "", title.replace(/^[^\p{L}\p{N}]+/u, ""))
    jump.type = "button"
    jump.append(el("span", "", String(target.querySelectorAll("tbody tr").length)))
    jump.setAttribute("aria-current", b.getAttribute("aria-selected"))
    jump.addEventListener("click", () => {
      b.click()
      group.scrollIntoView({ block: "start" })
    })
    b.addEventListener("click", () => {
      for (const sibling of index.querySelectorAll("button"))
        sibling.setAttribute("aria-current", String(sibling === jump))
    })
    item.append(jump)
    index.append(item)
  }
  for (const list of panel.querySelectorAll("h3 + ul")) {
    for (const item of list.children) {
      const node = item.firstChild
      if (node?.nodeType !== Node.TEXT_NODE) continue
      const token = node.data.split(/\s/u)[0]
      const status = statuses[token.replace(/\uFE0F/g, "")]
      if (!status) continue
      list.classList.add("queue-key")
      node.data = node.data.slice(token.length)
      item.prepend(el("span", "", status[2]))
    }
  }
  const fold = (s) =>
    s
      .toLowerCase()
      .replace(/ё/g, "е")
      .replace(/['’]/g, "")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
  let series = ""
  const entries = rows.map((row) => {
    const [num, name, status, note] = row.cells
    const title = name.textContent.trim()
    const raw = status.textContent.trim()
    const key = raw.replace(/\uFE0F/g, "")
    const [kind, label, symbol] = Object.hasOwn(statuses, key)
      ? statuses[key]
      : ["unknown", raw, ""]
    const subgame = num.textContent.trim() === "-"
    if (!subgame) series = title.endsWith(":") ? title : ""
    const search = fold((subgame ? series + " " : "") + title + " " + note.textContent)
    row.dataset.kind = kind
    const badge = el("span", "queue-status")
    const mark = el("span", "queue-mark", symbol)
    mark.setAttribute("aria-hidden", "true")
    badge.append(mark, el("span", "queue-label", label))
    badge.title = label
    if (kind !== "unknown") status.replaceChildren(badge)
    const thumb = el("span", "queue-cover")
    thumb.setAttribute("aria-hidden", "true")
    const files = Object.hasOwn(covers, title) ? covers[title] : []
    for (const file of files) {
      const img = el("img", "queue-image")
      img.alt = ""
      img.loading = "lazy"
      img.decoding = "async"
      img.src = prefix + "/static/queue/" + file
      img.addEventListener("error", () => img.remove(), { once: true })
      thumb.append(img)
    }
    if (files.length > 1) thumb.classList.add("queue-duo")
    if (files.length) {
      const wash = el("span", "queue-wash")
      const bg = thumb.firstChild.cloneNode()
      bg.addEventListener("error", () => bg.remove(), { once: true })
      wash.append(bg)
      thumb.prepend(wash)
    } else {
      const icon = el(
        "span",
        "queue-placeholder",
        kind === "points" ? "◆" : title === "Star Wars Marathon:" ? "✦" : "✚",
      )
      thumb.append(icon)
    }
    const text = el("span", "queue-name")
    text.append(...name.childNodes)
    name.append(thumb, text)
    if (!note.textContent.trim() && !note.querySelector("a,img")) note.classList.add("queue-blank")
    if (subgame) row.classList.add("queue-subgame")
    return { row, search, kind }
  })
  if (!archive) return
  const bar = el("div", "queue-tools")
  const search = el("input", "queue-search")
  search.type = "search"
  search.placeholder = "Поиск по играм и комментариям"
  search.setAttribute("aria-label", search.placeholder)
  const field = el("label", "queue-field")
  field.append(search)
  const filters = el("div", "queue-filters")
  filters.setAttribute("role", "group")
  filters.setAttribute("aria-label", "Результат прохождения")
  const empty = el("p", "queue-empty", "Совпадений нет. Попробуй другое название или фильтр.")
  empty.hidden = true
  const total = el("span", "queue-result")
  total.setAttribute("role", "status")
  let kind = "all"
  const buttons = new Map()
  function update() {
    const q = fold(search.value)
    const counts = { all: 0, done: 0, drop: 0, mixed: 0 }
    let visible = 0
    for (const item of entries) {
      const match = item.search.includes(q)
      if (match) {
        counts.all++
        counts[item.kind] = (counts[item.kind] || 0) + 1
      }
      item.row.hidden = !match || (kind !== "all" && kind !== item.kind)
      if (!item.row.hidden) visible++
    }
    for (const [key, button] of buttons) {
      button.setAttribute("aria-pressed", String(key === kind))
      button.lastChild.textContent = String(counts[key])
    }
    empty.hidden = visible !== 0
    total.textContent = "Показано " + visible + " из " + entries.length
  }
  for (const [key, label] of [
    ["all", "Все"],
    ["done", "Пройдено"],
    ["drop", "Брошено"],
    ["mixed", "Смешанно"],
  ]) {
    const button = el("button", "queue-filter", label)
    button.type = "button"
    button.append(el("span", "queue-count"))
    button.addEventListener("click", () => {
      kind = key
      update()
    })
    buttons.set(key, button)
    filters.append(button)
  }
  search.addEventListener("input", update)
  bar.append(field, filters, total)
  table.before(bar)
  table.after(empty)
  update()
  if (new URLSearchParams(location.search).get("queue") === "archive")
    group.querySelector('[aria-controls="' + panel.id + '"]')?.click()
}
