#!/usr/bin/env node
import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { drawShader, type Frame, type Key, matchesShortcut, runApp, split, text, truncate, wrap } from "tui"
import { changeGup, desktopUrl, gupletBin, listEvents, listGups, plain, submarineSize, type Action, type FleetEvent, type Gup } from "./guplet.ts"
import art from "./assets/submarines.json" with { type: "json" }
import settings from "./settings.json" with { type: "json" }

const DEMO = process.env.GUPLET_FLEET_DEMO === "1" || process.argv.includes("--demo")
const here = import.meta.dirname

// ---------- pixel art ----------

interface Sprite {
  w: number
  h: number
  px: number[] // 0xrrggbb, -1 transparent
}

const SUBMARINES: Record<string, Sprite> = Object.fromEntries(
  Object.entries(art.hulls).map(([size, rows]) => {
    const w = rows[0]!.length
    const palette: Record<string, string> = { ...art.palette, ...art.paint[size as keyof typeof art.paint] }
    const px = rows.flatMap((row) => [...row.padEnd(w, ".")].map((pixel) => pixel === "." ? -1 : parseInt(palette[pixel]!, 16)))
    return [size, { w, h: rows.length, px }]
  }),
)
const SCENES: Record<"below" | "below_night", { w: number; h: number; px: number[] }> = JSON.parse(
  readFileSync(`${here}/assets/scenes.json`, "utf8"),
)

const submarineOf = (size: string) => SUBMARINES[size] ?? SUBMARINES.default!
const sizeAt = (size: string, scale: number) => {
  const sprite = submarineOf(size)
  return { w: Math.max(3, Math.round(sprite.w * scale)), h: Math.max(3, Math.round(sprite.h * scale)) }
}
const scaled = new Map<string, Sprite>()

function look(size: string, scale: number): Sprite {
  const rounded = Math.max(0.3, Math.round(scale * 20) / 20)
  const key = `${size}:${rounded}`
  let sprite = scaled.get(key)
  if (!sprite) {
    const source = submarineOf(size)
    const { w, h } = sizeAt(size, rounded)
    // Nearest-neighbor sampling keeps the window frames and hull edges crisp.
    const px = Array.from({ length: w * h }, (_, i) => {
      const y = Math.floor((Math.floor(i / w) + 0.5) * source.h / h)
      const x = Math.floor(((i % w) + 0.5) * source.w / w)
      return source.px[y * source.w + x]!
    })
    sprite = { w, h, px }
    scaled.set(key, sprite)
  }
  return sprite
}

// ---------- the fleet ----------

interface Box extends Gup {
  name: string
  sprite: string
  state: string
}

type Region = "sea" | "deep"
const regionOf = (state: string): Region => ["paused", "stopped"].includes(state) ? "deep" : "sea"
const toBox = (gup: Gup): Box => ({
  ...gup,
  name: plain(gup.id),
  sprite: submarineSize(gup),
  state: gup.phase.toLowerCase(),
})

let boxes: Box[] = []
let selId = ""
let lastSea = ""
let lastDeep = ""
let message = ""
let refreshError = ""
let fleetRequest = 0
let refreshing = false
let panel: "help" | "events" | "details" | null = null
let scrollBack = 0
const HELP: [string, string][] = [
  ["← → tab", "choose a gup"],
  ["↓ / k", "view gups parked on the seabed"],
  ["↑ / k", "return to gups in open water"],
  ["⏎ / d", "open the desktop on a running desktop image"],
  ["e", "gup events (↑↓ to scroll)"],
  ["i", "gup details"],
  ["r", "resume a paused gup or start a stopped gup"],
  ["p", "pause and keep memory"],
  ["s s", "stop and keep the disk"],
  ["x x", "permanently delete"],
  ["g", "refresh"],
  ["?", "show keys"],
  ["q", "quit"],
]
let confirm: { action: "stop" | "delete"; id: string; until: number } | null = null
const changing = new Set<string>()
let eventRequest = 0
let events: FleetEvent[] = []
let eventStatus = ""

function updateFleet(next: Box[]) {
  const previous = new Map(boxes.map((b) => [b.id, b]))
  for (const b of next) {
    const was = previous.get(b.id)
    if (was && regionOf(was.state) !== regionOf(b.state)) startMove(b.id, regionOf(b.state))
    previous.delete(b.id)
  }
  for (const id of previous.keys()) {
    lastPos.delete(id)
    moves.delete(id)
  }
  boxes = next
  if (!current()) selId = seaList()[0]?.id ?? deepList()[0]?.id ?? ""
}

async function refresh(force = false) {
  if (refreshing && !force) return
  refreshing = true
  const request = ++fleetRequest
  try {
    const next = (DEMO ? demo.list() : await listGups()).map(toBox)
    if (request !== fleetRequest) return
    const previousSelection = selId
    updateFleet(next)
    refreshError = ""
    if (panel === "events" && previousSelection !== selId) void loadEvents()
  } catch (error) {
    if (request === fleetRequest) refreshError = (error as Error).message
  } finally {
    if (request === fleetRequest) refreshing = false
  }
}

const SIZE_ORDER = ["xlarge", "large", "default", "small"]
const seaList = () =>
  boxes.filter((b) => regionOf(b.state) === "sea")
    .sort((a, b) => SIZE_ORDER.indexOf(a.sprite) - SIZE_ORDER.indexOf(b.sprite) || a.createdAt.localeCompare(b.createdAt))
const deepList = () =>
  boxes.filter((b) => regionOf(b.state) === "deep")
    .sort((a, b) => (b.pausedAt ?? b.createdAt).localeCompare(a.pausedAt ?? a.createdAt))
const current = () => boxes.find((b) => b.id === selId)

async function loadEvents() {
  const request = ++eventRequest
  const box = current()
  events = []
  eventStatus = box ? "Reading events…" : "No gup selected"
  if (!box) return
  try {
    const result = DEMO ? demo.events(box.id) : await listEvents(box.id)
    if (request !== eventRequest) return
    events = result
    eventStatus = "No events for this gup"
  } catch (error) {
    if (request === eventRequest) eventStatus = `Events failed: ${(error as Error).message}`
  }
}

async function run(action: Action, box: Box) {
  changing.add(box.id)
  message = `${action} · ${box.name}…`
  try {
    if (DEMO) await demo.run(action, box.id)
    else await changeGup(action, box.id)
    if (action === "delete") {
      const target = placed.find((p) => p.box.id === box.id)
      if (target) bursts.push({ x: target.x + target.w / 2, y: (target.top + target.y) / 2, t0: clock })
    }
    message = `${action} · ${box.name} ✓`
  } catch (error) {
    message = `${action} failed · ${(error as Error).message}`
  } finally {
    await refresh(true)
    changing.delete(box.id)
    if (panel === "events" && current()?.id === box.id) void loadEvents()
  }
}

// ---------- the picture ----------

let W = 0
let H = 0 // one screen of pixels; open water above and the seabed below
let px = new Int32Array(1)
let camY = 0
let clock = 0

const WATER_SHADOW = 0x113d58
let night = 0

/**
 * How much it is night, 0 to 1, by the local clock (so the system's timezone): night from 20:00 to
 * 06:00, fading over an hour at dusk and at dawn. GUPLET_FLEET_TIME=day|night forces it.
 */
function nightness(d = new Date()) {
  const forced = process.env.GUPLET_FLEET_TIME
  if (forced === "night") return 1
  if (forced === "day") return 0
  const h = d.getHours() + d.getMinutes() / 60
  if (h >= 20 || h < 6) return 1
  if (h >= 19) return h - 19
  if (h < 7) return 7 - h
  return 0
}

function mix(a: number, b: number, t: number) {
  const ch = (s: number) => ((a >> s) & 255) + (((b >> s) & 255) - ((a >> s) & 255)) * t
  return (Math.round(ch(16)) << 16) | (Math.round(ch(8)) << 8) | Math.round(ch(0))
}
/** Paints a pixel at world coordinates. */
function plot(x: number, wy: number, c: number, cover = 1) {
  const sx = Math.round(x)
  const sy = Math.round(wy - camY)
  if (sx < 0 || sy < 0 || sx >= W || sy >= H || cover <= 0) return
  px[sy * W + sx] = cover >= 1 ? c : mix(px[sy * W + sx]!, c, cover)
}
function disc(cx: number, cy: number, r: number, c: number, cover = 1) {
  for (let j = Math.floor(-r); j <= Math.ceil(r); j++)
    for (let i = Math.floor(-r); i <= Math.ceil(r); i++) if (i * i + j * j <= r * r + 0.5) plot(cx + i, cy + j, c, cover)
}
function hash(s: string) {
  let h = 2166136261
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
  return h >>> 0
}
const rnd = (seed: number, k: number) => ((Math.imul(seed ^ (k * 2654435761), 1597334677) >>> 0) % 10000) / 10000
const ease = (p: number) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2)

let seaK = 1
let deepK = 1

function backdrop() {
  const day = SCENES.below
  const dark = SCENES.below_night
  const scale = Math.max(W / day.w, H / day.h)
  const margin = (day.w - W / scale) / 2
  for (let sy = 0; sy < H; sy++) {
    const wy = sy + camY
    // Let the light near the surface extend through the open-water view.
    const middle = day.h * 0.42
    const depth = wy < H ? wy / H * middle : middle + (wy - H) / H * (day.h - 1 - middle)
    const row = Math.max(0, Math.min(day.h - 1, Math.floor(depth))) * day.w
    for (let sx = 0; sx < W; sx++) {
      const at = row + Math.min(day.w - 1, Math.floor(margin + sx / scale))
      px[sy * W + sx] = night <= 0 ? day.px[at]! : night >= 1 ? dark.px[at]! : mix(day.px[at]!, dark.px[at]!, night)
    }
  }
  for (let k = 0; k < Math.floor(W / 5); k++) {
    const seed = hash(`particle${k}`)
    const x = (rnd(seed, 1) * W + clock * (1 + rnd(seed, 2))) % W
    const y = rnd(seed, 3) * H * 2
    plot(x, y, 0xaff7f3, 0.2 + 0.15 * Math.sin(clock + k))
  }
}

interface Spot {
  x: number
  y: number // bottom of the hull in world pixels
}

/** Pack active gups into lanes, with room for drift and labels. */
function packSea(sea: Box[], scale: number) {
  const spots = new Map<string, Spot>()
  const top = Math.max(9, H * 0.13)
  const bottom = H - 6
  let laneTop = top
  let y = -1
  let x = Infinity
  for (const b of sea) {
    const { w, h } = sizeAt(b.sprite, scale)
    if (y < 0 || x + w > W - 5) {
      y = Math.round(y < 0 ? top + h : laneTop + h)
      if (y > bottom) return null
      x = 6
      if (x + w > W - 5) return null
    }
    spots.set(b.id, { x, y })
    x += w + 12
    laneTop = Math.max(laneTop, y + 8)
  }
  return spots
}

function seaSpots(sea: Box[]) {
  const tallest = Math.max(1, ...sea.map((b) => submarineOf(b.sprite).h))
  const most = Math.min(3, (H * 0.5) / tallest)
  for (let step = Math.floor(most * 20); step >= 6; step--) {
    const scale = step / 20
    const spots = packSea(sea, scale)
    if (spots) {
      seaK = scale
      return spots
    }
  }
  seaK = 0.3
  return new Map(sea.map((b, i) => [b.id, { x: 4 + ((i * 17) % Math.max(1, W - 20)), y: Math.round(H * 0.9) }]))
}

/** Keep one row of parked gups per page so the hull silhouettes remain readable. */
function deepPages(deep: Box[]) {
  const pages: Map<string, Spot>[] = [new Map()]
  const tallest = Math.max(1, ...deep.map((b) => submarineOf(b.sprite).h))
  deepK = Math.max(0.3, Math.floor(Math.min(2, W / 102, (H * 0.6) / tallest) * 20) / 20)
  const y = 2 * H - 7
  let x = 6
  for (const b of deep) {
    const { w } = sizeAt(b.sprite, deepK)
    if (x > 6 && x + w > W - 5) {
      pages.push(new Map())
      x = 6
    }
    pages[pages.length - 1]!.set(b.id, { x, y })
    x += w + 10
  }
  return pages
}

// Keep the last position so the same sub can follow a gup between the two views.
const moves = new Map<string, { to: Region; t0: number; from: Spot | null }>()
const lastPos = new Map<string, Spot>()
function startMove(id: string, to: Region) {
  moves.set(id, { to, t0: clock, from: lastPos.get(id) ?? null })
}

const bursts: { x: number; y: number; t0: number }[] = []

function drawSubmarine(sprite: Sprite, x: number, y: number, direction: number, tilt: number, shade: number) {
  const top = y - sprite.h + 1
  for (let j = 0; j < sprite.h; j++) {
    for (let i = 0; i < sprite.w; i++) {
      const color = sprite.px[j * sprite.w + (direction < 0 ? sprite.w - 1 - i : i)]!
      if (color < 0) continue
      const wy = top + j + Math.round((i - sprite.w / 2) * tilt)
      plot(x + i, wy, mix(color, WATER_SHADOW, shade))
    }
  }
  return top
}

function headlight(x: number, y: number, direction: number, width: number) {
  const reach = Math.max(5, Math.round(width * 0.38))
  for (let distance = 1; distance <= reach; distance++) {
    const spread = Math.floor(distance / 4)
    const opacity = (1 - distance / (reach + 1)) * (0.24 + night * 0.22)
    for (let offset = -spread; offset <= spread; offset++) {
      plot(x + distance * direction, y + offset, 0xc6ffdf, opacity)
    }
  }
}

function bubbleTrail(x: number, y: number, direction: number, seed: number, diving: boolean) {
  for (let k = 0; k < (diving ? 8 : 5); k++) {
    const progress = (clock * (diving ? 1.2 : 0.9) + rnd(seed, k)) % 1
    const bx = x - direction * (2 + progress * 12) + Math.sin(clock * 3 + k) * 1.3
    const by = y - progress * (diving ? 15 : 8)
    disc(bx, by, progress > 0.5 ? 0.8 : 0.4, 0xd0fff1, 0.8 * (1 - progress))
  }
}

function drawBurst(burst: (typeof bursts)[number]) {
  const age = clock - burst.t0
  for (let i = 0; i < 12; i++) {
    const angle = i / 12 * 2 * Math.PI
    const radius = age * (7 + rnd(Math.round(burst.t0 * 1000), i) * 12)
    disc(burst.x + Math.cos(angle) * radius, burst.y + Math.sin(angle) * radius - age * 5, 0.8, 0xc6fff4, 1 - age / 1.1)
  }
}

let placed: { box: Box; x: number; y: number; top: number; w: number }[] = []
let pageInfo = ""

function scene() {
  const sea = seaList()
  const deep = deepList()
  const spotsSea = seaSpots(sea)
  const pages = deepPages(deep)
  backdrop()
  const want = regionOf(current()?.state ?? "running") === "deep" ? selId : lastDeep
  const page = Math.max(0, pages.findIndex((p) => p.has(want)))
  pageInfo = pages.length > 1 ? `seabed ${page + 1}/${pages.length}` : ""
  const spotsDeep = pages[page]!
  placed = []

  const spotOf = (b: Box): Spot | null => (regionOf(b.state) === "sea" ? spotsSea.get(b.id) : spotsDeep.get(b.id)) ?? null
  const draw: { b: Box; at: Spot; moving: number; to?: Region }[] = []
  for (const b of [...deep, ...sea]) {
    const home = spotOf(b)
    const m = moves.get(b.id)
    if (m) {
      const dur = m.to === "deep" ? 5 : 4
      const p = Math.min(1, (clock - m.t0) / dur)
      const from = m.from ?? (m.to === "sea" && home ? { x: home.x, y: 2 * H - 2 } : null)
      const to = home ?? (from ? { x: from.x, y: 2 * H + 30 } : null)
      if (p >= 1 || !from || !to) moves.delete(b.id)
      else {
        const e = m.to === "deep" ? p * p : ease(p)
        draw.push({ b, at: { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e }, moving: p, to: m.to })
        continue
      }
    }
    if (home) draw.push({ b, at: home, moving: -1 })
  }
  draw.sort((a, b) => a.at.y - b.at.y)

  for (const { b, at, moving, to } of draw) {
    const seed = hash(b.id)
    const parked = moving < 0 && regionOf(b.state) === "deep"
    const running = b.state === "running"
    const drifting = running && moving < 0
    const direction = drifting && Math.cos(clock * 0.35 + seed) < 0 ? -1 : 1
    const x = Math.round(at.x + (drifting ? Math.sin(clock * 0.35 + seed) * 3 : 0))
    const y = Math.round(at.y + (drifting ? Math.sin(clock * 1.6 + (seed & 15)) : 0))
    const tilt = moving >= 0 ? (to === "deep" ? 0.22 : -0.18) * Math.sin(moving * Math.PI) : 0
    const scale = moving < 0 ? (parked ? deepK : seaK)
      : to === "deep" ? seaK + (deepK - seaK) * moving : deepK + (seaK - deepK) * moving
    const sprite = look(b.sprite, scale)
    const noseX = x + (direction > 0 ? sprite.w - 1 : 0)
    const sternX = x + (direction > 0 ? 0 : sprite.w - 1)
    const lightY = y - Math.floor(sprite.h * 0.36)
    if (running && moving < 0) headlight(noseX, lightY, direction, sprite.w)
    const shade = (parked ? 0.38 : 0.03) + night * 0.22
    const top = drawSubmarine(sprite, x, y, direction, tilt, shade)
    if (running && moving < 0) plot(noseX, lightY, 0xfff4b5)
    if ((running && !parked) || moving >= 0) bubbleTrail(sternX, lightY, direction, seed, moving >= 0)
    if (!parked && moving < 0) {
      const remaining = b.expiresAt ? Date.parse(b.expiresAt) - Date.now() : Infinity
      const warning = b.state === "failed" || (remaining > 0 && remaining < 600_000)
      if (warning && Math.sin(clock * 6) > -0.3) {
        const color = b.state === "failed" ? 0xff634f : 0xffca5e
        disc(x + Math.floor(sprite.w / 2), top + 1, 1.2, color, 0.85)
      }
    }
    lastPos.set(b.id, { x, y })
    placed.push({ box: b, x, y, top, w: sprite.w })
  }

  for (const burst of bursts) drawBurst(burst)
  for (let i = bursts.length - 1; i >= 0; i--) if (clock - bursts[i]!.t0 > 1.1) bursts.splice(i, 1)

  // The camera follows the gup marked by the yellow arrow.
  const sel = placed.find((p) => p.box.id === selId)
  if (sel) {
    const ay = sel.top - 5 - Math.round(Math.abs(Math.sin(clock * 4)) * 2)
    const ax = sel.x + Math.floor(sel.w / 2)
    for (let j = 0; j < 3; j++) for (let i = -(2 - j); i <= 2 - j; i++) plot(ax + i, ay + j, 0xffe14d)
  }
}

// ---------- the app ----------

function statusOf(b: Box) {
  if (b.archived && b.state === "paused") return "paused · archived"
  if (b.expired && b.state === "paused") return "paused · lease expired"
  return b.state
}

let lastTime = 0

function view(frame: Frame) {
  if (frame.rect.columns < 24 || frame.rect.rows < 8) {
    text(frame, frame.rect.x, frame.rect.y, "Resize terminal")
    return
  }
  clock = frame.time / 1000
  const dt = Math.min(0.1, clock - lastTime)
  lastTime = clock
  const [top, info] = split(frame.rect, "rows", [-1, 2])
  night = nightness()
  W = top!.columns
  H = top!.rows * 2
  if (px.length !== W * H) px = new Int32Array(W * H)

  // The camera follows the selected gup between open water and the seabed.
  const box = current()
  const sel = box && lastPos.get(box.id)
  const target = !box ? 0 : moves.has(box.id) && sel ? Math.max(0, Math.min(H, sel.y - H * 0.6)) : regionOf(box.state) === "deep" ? H : 0
  camY += (target - camY) * Math.min(1, dt * 3)
  if (Math.abs(target - camY) < 0.5) camY = target

  scene()
  drawShader(frame, top!, (x, y) => px[y * W + x] ?? 0)

  for (const p of placed) {
    const isSel = p.box.id === selId
    const row = top!.y + Math.floor((p.y + 2 - camY) / 2) + 1
    if (row < top!.y || row >= top!.y + top!.rows) continue
    const bg = p.y > H ? "#0d3b45" : "#0b4f86"
    const x = Math.max(0, p.x)
    const name = truncate(p.box.name, Math.min(Math.max(6, p.w + 6), W - x))
    text(frame, top!.x + x, row, name, { fg: isSel ? "#ffe14d" : "#ffffff", bg, bold: isSel })
  }
  if (pageInfo && camY > H * 0.5) text(frame, top!.x + 1, top!.y, ` ${pageInfo} `, { fg: "#cfefff", bg: "#0d3b45" })

  // Two lines under the water. First: the selected gup, and the keys when there's room.
  // The keys, most useful first: as many as fit at the right of the two lines.
  const KEYS = ["[?] help", "[p] pause", "[r] resume", "[e] events", "[i] details", "[k] seabed", "[←→] gup", "[q] quit"]
  let nextKey = 0
  const keysAt = (y: number, from: number) => {
    let s = ""
    while (nextKey < KEYS.length && from + s.length + KEYS[nextKey]!.length + 4 < info!.x + info!.columns) s += (s ? "  " : "") + KEYS[nextKey++]
    if (s) text(frame, info!.x + info!.columns - s.length - 1, y, s, { fg: "#9aa3ad" })
  }
  let used = text(frame, info!.x + 1, info!.y, DEMO ? "guplet fleet · demo" : "guplet fleet", { fg: "#60ccae", bold: true })
  if (box && used + 4 < info!.columns) {
    const summary = [box.name, plain(box.size ?? ""), statusOf(box)].filter(Boolean).join(" · ")
    used = text(frame, used + 2, info!.y, truncate(summary, info!.columns - used - 3), { fg: "#ffe14d" })
  }
  const sea = seaList().length
  const counts = boxes.length ? `${sea} in open water · ${boxes.length - sea} on seabed` : "No gups in this fleet"
  const notice = refreshError ? `List failed · ${refreshError}` : message
  const second = { s: notice || counts, fg: notice ? "#f5a623" as const : "#8f8f8f" as const }
  keysAt(info!.y, used)
  const secondEnd = text(frame, info!.x + 1, info!.y + 1, truncate(second.s, info!.columns - 2), { fg: second.fg })
  keysAt(info!.y + 1, secondEnd)

  if (panel === "help") drawPanel(frame, "keys", HELP.map(([k, d]) => ({ s: `${k.padEnd(9)}${d}` })), 40)
  if (panel === "details" && box) drawPanel(frame, box.name, detailsOf(box), 90)
  if (panel === "events") {
    const w = Math.min(110, frame.rect.columns - 4)
    const all = events.flatMap((event) => {
      const time = new Date(event.createdAt).toTimeString().slice(0, 5)
      const line = `${time} · ${plain(event.type)} · ${plain(event.message)}`
      const fg = event.severity === "error" || event.severity === "warning" ? "#f5a623" : "#e8eef5"
      return wrap(line, w - 4).map((s) => ({ s, fg: fg as `#${string}` }))
    })
    const room = Math.max(1, frame.rect.rows - 6)
    scrollBack = Math.max(0, Math.min(scrollBack, all.length - room))
    const end = all.length - scrollBack
    const title = `${box?.name ?? "Gup"} events`
    drawPanel(frame, title, all.length ? all.slice(Math.max(0, end - room), end) : [{ s: eventStatus }], w)
  }
}

/** A box over the middle of the screen, as wide as its text up to `max`. */
function drawPanel(frame: Frame, title: string, rows: { s: string; fg?: `#${string}` }[], max: number) {
  const w = Math.min(frame.rect.columns - 2, Math.max(title.length + 8, ...rows.map((r) => r.s.length + 4)), max)
  const out = [{ s: `╭─ ${truncate(title, w - 6)} `.padEnd(w - 1, "─") + "╮", fg: "#ffe14d" as const }]
  for (const r of rows.slice(0, frame.rect.rows - 2)) out.push({ s: `│ ${truncate(r.s, w - 4).padEnd(w - 4)} │`, fg: r.fg ?? "#e8eef5" })
  out.push({ s: "╰" + "─".repeat(w - 2) + "╯", fg: "#ffe14d" })
  const x = frame.rect.x + Math.max(0, Math.floor((frame.rect.columns - w) / 2))
  const y = frame.rect.y + Math.max(0, Math.floor((frame.rect.rows - out.length) / 2))
  out.forEach((r, i) => text(frame, x, y + i, r.s, { fg: r.fg, bg: "#14203a" }))
}

function detailsOf(b: Box) {
  const when = (t?: string) => t && Date.parse(t) > 0 ? new Date(t).toLocaleString() : "—"
  const rows: [string, string][] = [
    ["id", b.id],
    ["image", b.os || b.image || "—"],
    ["size", b.size || "—"],
    ["resources", b.vcpu ? `${b.vcpu} vCPU · ${b.memoryMiB ?? "—"} MiB · ${b.diskGiB ?? "—"} GiB` : "—"],
    ["state", statusOf(b)],
    ["location", b.location || "—"],
    ["created", when(b.createdAt)],
    ["lease ends", when(b.expiresAt)],
    ["delete at", when(b.deleteAt)],
  ]
  if (b.message) rows.push(["status", b.message])
  return rows.map(([k, v]) => ({ s: `${k.padEnd(13)}${plain(v)}` }))
}

async function openDesktop(box: Box) {
  if (DEMO) {
    message = `Demo · would open ${box.name}'s desktop`
    return
  }
  message = `Opening desktop · ${box.name}…`
  try {
    const url = await desktopUrl(box.id)
    const browser = process.platform === "darwin" ? ["open", []] as const
      : process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler"]] as const
        : ["xdg-open", []] as const
    execFile(browser[0], [...browser[1], url.href], (error) => {
      message = error ? "Could not open the browser" : `Opened desktop · ${box.name}`
    })
  } catch (error) {
    message = `Desktop failed · ${(error as Error).message}`
  }
}

function keys(key: Key) {
  const box = current()
  const pick = (b: Box | undefined) => {
    if (!b) return
    selId = b.id
    if (regionOf(b.state) === "sea") lastSea = b.id
    else lastDeep = b.id
    confirm = null
    message = ""
  }
  const step = (by: number) => {
    const list = box && regionOf(box.state) === "deep" ? deepList() : seaList()
    const i = list.findIndex((b) => b.id === selId)
    pick(list[(i + by + list.length) % Math.max(1, list.length)])
  }
  const is = (...names: string[]) => names.some((n) => matchesShortcut(key, n))
  const prior = confirm
  confirm = null
  if (prior) message = ""
  if (key.text === "?") return (panel = panel === "help" ? null : "help"), true
  if (panel === "events" && is("up", "k")) return scrollBack++, true
  if (panel === "events" && is("down", "j")) return (scrollBack = Math.max(0, scrollBack - 1)), true
  if (is("e") && panel !== "events") {
    panel = "events"
    scrollBack = 0
    void loadEvents()
    return true
  }
  if (is("i") && panel !== "details") return (panel = "details"), true
  if (panel) return (panel = null), true
  if (is("right", "tab")) return step(1), true
  if (is("left", "shift+tab")) return step(-1), true
  const dive = () => pick(deepList().find((b) => b.id === lastDeep) ?? deepList()[0])
  const openWater = () => pick(seaList().find((b) => b.id === lastSea) ?? seaList()[0])
  if (is("down")) return dive(), true
  if (is("up")) return openWater(), true
  if (is("k")) return (box && regionOf(box.state) === "deep" ? openWater() : dive()), true
  if (is("g")) return (message = ""), void refresh(true), true
  if (!box) return false
  if (!is("enter", "d", "r", "p", "s", "x")) return false
  if (changing.has(box.id)) return (message = `Operation in progress · ${box.name}`), true
  if (is("enter", "d")) {
    if (box.state === "running") void openDesktop(box)
    else message = `Desktop requires a running gup · ${box.name}`
    return true
  }
  if (is("r")) {
    if (box.state === "paused" || box.state === "stopped") void run(box.state === "paused" ? "resume" : "start", box)
    else message = `Select a paused or stopped gup · ${box.name} is ${box.state}`
    return true
  }
  if (is("p")) {
    if (box.state === "running") void run("pause", box)
    else message = `Pause a running gup · ${box.name} is ${box.state}`
    return true
  }
  const action = is("x") ? "delete" : "stop"
  if (action === "stop" && !["running", "paused"].includes(box.state)) {
    message = `Stop a running or paused gup · ${box.name} is ${box.state}`
  } else if (prior?.action === action && prior.id === box.id && prior.until >= Date.now()) {
    void run(action, box)
  } else {
    confirm = { action, id: box.id, until: Date.now() + settings.confirmationMs }
    message = action === "delete" ? `Press x again to permanently delete ${box.name}`
      : `Press s again to stop ${box.name} and keep its disk`
  }
  return true
}

// ---------- a made-up fleet, for trying the harbor without touching real sandboxes ----------

const demo = (() => {
  const minutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString()
  const mk = (id: string, size: string, phase: string, extra: Partial<Gup> = {}): Gup => ({
    id, size, phase, os: "toolbox", createdAt: minutes(-300), expiresAt: minutes(50), ...extra,
  })
  const fleet: Gup[] = [
    mk("gup-surveyor", "l", "Running", { os: "claude-code" }),
    mk("gup-ci-runner", "m4", "Running", { os: "codex" }),
    mk("gup-scratch", "s", "Starting", { os: "ubuntu-24.04" }),
    mk("gup-docs-site", "m", "Running", { expiresAt: minutes(4) }),
    mk("gup-broken-build", "m", "Failed", { message: "Guest did not become ready" }),
    mk("gup-workstation", "xl", "Running", { os: "omarchy" }),
    mk("gup-nightly", "l", "Paused", { pausedAt: minutes(-37), archived: true }),
    mk("gup-migration", "s", "Stopped"),
    mk("gup-preview", "m", "Paused", { pausedAt: minutes(-18), expired: true }),
  ]
  const recorded = new Map<string, FleetEvent[]>()
  let eventId = 1
  const record = (id: string, type: string, message: string) => {
    const history = recorded.get(id) ?? []
    history.push({ id: eventId++, type, severity: "info", message, createdAt: minutes(0) })
    recorded.set(id, history)
  }
  for (const gup of fleet) record(gup.id, "created", `${gup.os} · ${gup.size}`)
  return {
    list: () => fleet,
    events: (id: string) => recorded.get(id) ?? [],
    run: async (action: Action, id: string) => {
      await new Promise((resolve) => setTimeout(resolve, 1200))
      const index = fleet.findIndex((gup) => gup.id === id)
      const gup = fleet[index]
      if (!gup) throw new Error("gup no longer exists")
      if (action === "delete") {
        fleet.splice(index, 1)
      } else {
        gup.phase = action === "pause" ? "Paused" : action === "stop" ? "Stopped" : "Running"
        gup.pausedAt = gup.phase === "Paused" ? minutes(0) : undefined
        gup.archived = false
        gup.expired = false
        if (gup.phase === "Running") gup.expiresAt = minutes(60)
      }
      record(id, action, action === "delete" ? "Deleted" : gup.phase)
    },
  }
})()

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log("Usage: guplet-fleet [--demo]\nUses the current guplet CLI login. Press ? for keys.")
} else {
  try {
    updateFleet((DEMO ? demo.list() : await listGups()).map(toBox))
    const app = runApp({
      fps: 15,
      view,
      keys(key) {
        if (matchesShortcut(key, "q")) {
          app.exit()
          return true
        }
        return keys(key)
      },
    })
    setInterval(() => void refresh(), settings.refreshMs)
  } catch (error) {
    console.error(`guplet fleet · ${(error as Error).message}`)
    if (!DEMO) console.error(`Check ${gupletBin} gup list or run ${gupletBin} login.`)
    process.exitCode = 1
  }
}
