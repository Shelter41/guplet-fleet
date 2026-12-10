#!/usr/bin/env node
import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { drawShader, type Frame, type Key, matchesShortcut, runApp, split, text, truncate, wrap } from "tui"
import { changeGup, desktopUrl, gupletBin, listEvents, listGups, plain, shipSize, type Action, type FleetEvent, type Gup } from "./guplet.ts"
import settings from "./settings.json" with { type: "json" }

const DEMO = process.env.GUPLET_FLEET_DEMO === "1" || process.argv.includes("--demo")
const here = import.meta.dirname

// ---------- assets (made by tools/ships.cjs and tools/scenes.cjs) ----------

interface Sprite {
  w: number
  h: number
  px: number[] // 0xrrggbb, -1 clear
  deck: number // the row the crew stands on
}
type Pose = "sail" | "furled" | "wreck" | "bones"
const SHIPS: Record<string, Record<Pose, Sprite>> = JSON.parse(readFileSync(`${here}/assets/ships.json`, "utf8"))
const SCENES: Record<"above" | "below" | "above_night" | "below_night", { w: number; h: number; px: number[] }> = JSON.parse(
  readFileSync(`${here}/assets/scenes.json`, "utf8"),
)
// The beach in the art sweeps out across the bottom of the sea. Below the middle, pull each row's
// sea leftwards over the sand so the foam line runs down the left in a gentle curve instead. The
// night art is too dark to find its own shoreline, but it has the day's layout, so both use the day's.
{
  const { w, h, px } = SCENES.above
  const water = (c: number) => (c & 255) > ((c >> 16) & 255) + 30 && ((c >> 16) & 255) < 200
  const edge = Array.from({ length: h }, (_, y) => {
    let run = 0
    for (let x = 0; x < w; x++) {
      run = water(px[y * w + x]!) ? run + 1 : 0
      if (run >= 8) return x - 7
    }
    return w
  })
  const y0 = Math.round(h * 0.62)
  for (let y = y0 + 1; y < h; y++) if (edge[y]! < edge[y - 1]! || edge[y]! >= w) edge[y] = edge[y - 1]!
  for (const scene of [SCENES.above, SCENES.above_night]) {
    for (let y = y0; y < h; y++) {
      const cap = Math.round(edge[y0]! + (y - y0) * 0.4)
      if (edge[y]! <= cap) continue
      const shift = edge[y]! - cap - 2
      const row = scene.px.slice(y * w, (y + 1) * w)
      for (let x = cap; x < w; x++) {
        let src = x + shift
        if (src >= w) src = edge[y]! + 30 + ((src - w) % Math.max(1, w - edge[y]! - 30)) // wrap round into open sea
        scene.px[y * w + x] = row[Math.min(w - 1, src)]!
      }
      // Grass doesn't run into the sea: a strip of this row's sand before the foam.
      const sand = row[Math.max(0, edge[y]! - 4)]!
      for (let x = Math.max(0, cap - 7); x < cap; x++) {
        const c = scene.px[y * w + x]!
        const [r, g, b] = [(c >> 16) & 255, (c >> 8) & 255, c & 255]
        if (g > r + 10 || (b > r && b > 60 && scene === SCENES.above)) scene.px[y * w + x] = sand
      }
    }
  }
}
// Where the shore ends on each row of the sea backdrop, in its pixels: the start of the first run of
// open water from the left. Wave crests out at sea are too short to count as land.
const SHORE: number[] = (() => {
  const { w, h, px } = SCENES.above
  const water = (c: number) => (c & 255) > ((c >> 16) & 255) + 30 && ((c >> 16) & 255) < 200
  const edge = Array.from({ length: h }, (_, y) => {
    let run = 0
    for (let x = 0; x < w; x++) {
      run = water(px[y * w + x]!) ? run + 1 : 0
      if (run >= 8) return x - 7
    }
    return w
  })
  // Rows above the horizon are sky, not land; and a ship's hull reaches a row or two lower.
  return edge.map((_, y) => Math.max(...edge.slice(y, y + 3).map((e, i) => (y + i < h * 0.12 ? 0 : e))))
})()

for (const poses of Object.values(SHIPS))
  for (const s of Object.values(poses)) {
    // The deck: the top row that is mostly dark wood, so crew stand on the hull, not in the sails.
    s.deck = Math.floor(s.h * 0.7)
    for (let r = 0; r < s.h; r++) {
      let wood = 0
      for (let c = 0; c < s.w; c++) {
        const v = s.px[r * s.w + c]!
        if (v < 0) continue
        const [R, G, B] = [(v >> 16) & 255, (v >> 8) & 255, v & 255]
        if (R > G && G >= B && R - B > 30 && (R + G + B) / 3 < 150) wood++
      }
      if (wood >= s.w * 0.45) {
        s.deck = r
        break
      }
    }
  }
const shipOf = (type: string) => SHIPS[type] ?? SHIPS.default!

/** The size of a ship at a scale, without making it. */
const sizeAt = (type: string, pose: Pose, k: number) => {
  const s = shipOf(type)[pose]
  return { w: Math.max(3, Math.round(s.w * k)), h: Math.max(3, Math.round(s.h * k)) }
}
const scaled = new Map<string, Sprite>()
/** A ship at a scale, nearest-neighbour so pixels stay crisp, cached per 0.05 step. */
function look(type: string, pose: Pose, scale: number): Sprite {
  const k = Math.max(0.3, Math.round(scale * 20) / 20)
  const key = `${type}:${pose}:${k}`
  let out = scaled.get(key)
  if (!out) {
    const src = shipOf(type)[pose]
    const { w, h } = sizeAt(type, pose, k)
    const px = new Array<number>(w * h)
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++)
        px[j * w + i] = src.px[Math.min(src.h - 1, Math.floor(((j + 0.5) * src.h) / h)) * src.w + Math.min(src.w - 1, Math.floor(((i + 0.5) * src.w) / w))]!
    out = { w, h, px, deck: Math.min(h - 1, Math.round((src.deck * h) / src.h)) }
    scaled.set(key, out)
  }
  return out
}
const CREW: Record<string, number> = { small: 1, default: 2, large: 3, xlarge: 4 }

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
  sprite: shipSize(gup),
  state: gup.phase.toLowerCase(),
})

function imageColor(box: Box) {
  switch (box.os) {
    case "claude-code": return 0xd97757
    case "codex": return 0x10a37f
    default: return undefined
  }
}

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
  ["← → tab", "choose a ship"],
  ["↓ / k", "dive to the graveyard"],
  ["↑ / k", "surface"],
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
  if (action === "stop" || (action === "delete" && regionOf(box.state) === "sea")) fireAt(box.id)
  try {
    if (DEMO) await demo.run(action, box.id)
    else await changeGup(action, box.id)
    if (action === "delete") {
      const target = placed.find((p) => p.box.id === box.id)
      if (target) booms.push({ x: target.x + target.w / 2, y: target.y - 4, t0: clock, big: true })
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
let H = 0 // one screen of pixels; the world is two screens tall, sea above and graveyard below
let px = new Int32Array(1)
let camY = 0
let clock = 0

const SEA_DAY = 0x1673b8
const DEEP_DAY = 0x0d4a5a
let SEA_TINT = SEA_DAY
let DEEP_TINT = DEEP_DAY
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

// How the sea backdrop sits on screen: cropped from its left by `cropX` (to drop the shore when the
// fleet is cramped), then scaled by `aboveS`. And the ships' scales, at sea and in the graveyard.
let cropX = 0
let aboveS = 1
let seaK = 1
let deepK = 1
const fitAbove = (crop: number) => Math.max(W / (SCENES.above.w - crop), H / SCENES.above.h)
/** Screen x where the shore ends at world row y; 0 when it's off screen. */
function shoreAt(y: number) {
  const row = Math.max(0, Math.min(SCENES.above.h - 1, Math.floor(y / aboveS)))
  return Math.max(0, Math.ceil((SHORE[row]! - cropX) * aboveS))
}

/** The backdrops, scaled to cover the screen, nearest-neighbour: above anchored top, below bottom. */
function backdrop() {
  for (let sy = 0; sy < H; sy++) {
    const wy = sy + camY
    // Day and night share one layout, so both are read at the same pixel and mixed by the hour.
    const day = wy < H ? SCENES.above : SCENES.below
    const dark = wy < H ? SCENES.above_night : SCENES.below_night
    const s = wy < H ? aboveS : Math.max(W / day.w, H / day.h)
    const crop = wy < H ? cropX : 0
    const local = wy < H ? wy : wy - H
    const srcY = wy < H ? Math.floor(local / s) : day.h - 1 - Math.floor((H - 1 - local) / s)
    const row = Math.max(0, Math.min(day.h - 1, srcY)) * day.w
    for (let sx = 0; sx < W; sx++) {
      const at = row + Math.min(day.w - 1, crop + Math.floor(sx / s))
      px[sy * W + sx] = night <= 0 ? day.px[at]! : night >= 1 ? dark.px[at]! : mix(day.px[at]!, dark.px[at]!, night)
    }
  }
  // The surface between the two: a line of foam, and sparkles drifting on the sea.
  for (let x = 0; x < W; x++) plot(x, H, 0xcfefff, 0.5 + 0.3 * Math.sin(x * 0.7 + clock * 3))
  for (let k = 0; k < Math.floor(W / 6); k++) {
    const seed = hash(`spark${k}`)
    const on = Math.sin(clock * 2 + k) > 0.92
    const sy = H * 0.15 + rnd(seed, 2) * H * 0.8
    const sx = rnd(seed, 1) * W
    if (on && sx > shoreAt(sy) + 2) plot(sx, sy, 0xffffff, 0.8)
  }
}

interface Spot {
  x: number
  y: number // the waterline (sea) or the sand (deep), world pixels
  back?: boolean
}

/**
 * Where every live ship sits, and how big: the largest scale at which the whole fleet fits in lanes
 * of open water right of the shore, no ship touching another or the shore. Ships come biggest first,
 * so each lane's first ship is its tallest, and a lane starts below the one behind it.
 */
function packSea(sea: Box[], k: number) {
  const spots = new Map<string, Spot>()
  const top = Math.max(9, H * 0.1) // leave room for the selection marker above the mast
  const bottom = H - 6 // leave room for the label below the hull
  const GAP = 10 // a sailing ship drifts 4px either way
  let laneTop = top
  let y = -1
  let x = Infinity
  for (const b of sea) {
    const { w, h } = sizeAt(b.sprite, "sail", k)
    if (y < 0 || x + w > W - 4) {
      y = Math.round(y < 0 ? top + h : laneTop + h)
      if (y > bottom) return null
      x = shoreAt(y) + 6
      if (x + w > W - 4) return null
    }
    spots.set(b.id, { x, y })
    x += w + GAP
    laneTop = Math.max(laneTop, y + 2)
  }
  return spots
}
function seaSpots(sea: Box[]) {
  // The biggest a ship gets: its fleet's tallest no more than half the water's height, at most 3x.
  const tallest = Math.max(1, ...sea.map((b) => shipOf(b.sprite).sail.h))
  const most = Math.min(3, (H * 0.5) / tallest)
  const fit = () => {
    for (let k = most; k >= 0.3; k -= 0.05) {
      const spots = packSea(sea, k)
      if (spots) return { spots, k }
    }
    return null
  }
  cropX = 0
  aboveS = fitAbove(0)
  let best = fit()
  if (!best || best.k < 1) {
    // Cramped: drop the shore from the picture, up to the rows the screen shows, and fit again.
    const rows = Math.min(SCENES.above.h, Math.ceil(H / fitAbove(0)) + 2)
    cropX = Math.min(SCENES.above.w - 40, Math.max(...SHORE.slice(0, rows)) + 2)
    aboveS = fitAbove(cropX)
    best = fit()
  }
  // Still too many for the water: the smallest scale, and they overlap.
  seaK = best?.k ?? 0.3
  return best?.spots ?? packSea(sea, 0.3) ?? new Map(sea.map((b, i) => [b.id, { x: 4 + ((i * 17) % Math.max(1, W - 20)), y: Math.round(H * 0.9) }]))
}

/** The graveyard: pages of wrecks on the sand, newest first, a wreck about 60% of the screen tall. */
function deepPages(deep: Box[]) {
  const pages: Map<string, Spot>[] = [new Map()]
  const tallest = Math.max(1, ...deep.map((b) => shipOf(b.sprite).wreck.h))
  deepK = Math.max(0.3, Math.min(3, (H * 0.6) / tallest))
  // ponytail: one row of wrecks a page reads clearly; a second row only crowded a short terminal
  const rows = [H + Math.min(H - 6, Math.round(H * 0.93))]
  let row = 0
  let x = 4
  for (const b of deep) {
    const { w } = sizeAt(b.sprite, "wreck", deepK)
    if (x + w > W - 4) {
      row++
      x = 4 + (row % 2) * 6
      if (row >= rows.length) {
        pages.push(new Map())
        row = 0
        x = 4
      }
    }
    pages[pages.length - 1]!.set(b.id, { x, y: rows[row]!, back: row === 0 })
    x += w + 6
  }
  return pages
}

// Ships moving between the sea and the graveyard, and the last place each ship was drawn.
const moves = new Map<string, { to: Region; t0: number; from: Spot | null }>()
const lastPos = new Map<string, Spot>()
function startMove(id: string, to: Region) {
  moves.set(id, { to, t0: clock, from: lastPos.get(id) ?? null })
}

// Cannonballs fired from behind the camera, explosions, and the planks a deleted ship leaves.
const shots: { id: string; t0: number; done?: boolean }[] = []
const booms: { x: number; y: number; t0: number; big: boolean }[] = []

function drawShip(s: Sprite, pose: Pose, x: number, y: number, o: { flip?: boolean; tilt?: number; murk?: number; sink?: boolean; flag?: number }) {
  // Afloat, the keel sits a little under the waterline; on the sand, the hull sinks into it.
  const sub = Math.max(1, Math.round(s.h * (pose === "wreck" || pose === "bones" ? 0.08 : 0.12)))
  const top = y - s.h + sub
  const tilt = o.tilt ?? 0
  for (let j = 0; j < s.h; j++)
    for (let i = 0; i < s.w; i++) {
      let v = s.px[j * s.w + (o.flip ? s.w - 1 - i : i)]!
      if (v < 0) continue
      const wy = top + j + Math.round((i - s.w / 2) * tilt)
      // The pennants fly the color of the gup image.
      // Flag reds are at least 2.5x as red as green; the hull's browns at most 1.6x.
      if (o.flag !== undefined) {
        const [r, g, bl] = [(v >> 16) & 255, (v >> 8) & 255, v & 255]
        if (r > 120 && r > g * 2.2 && r > bl * 3) v = r > 180 ? o.flag : mix(o.flag, 0x000000, 0.25)
      }
      if (night) v = mix(v, 0x0b1838, night * 0.45) // moonlight
      if (o.murk) v = mix(v, DEEP_TINT, o.murk)
      if (wy >= H) v = mix(v, DEEP_TINT, 0.2)
      else if (wy > y && !o.sink) v = mix(v, SEA_TINT, 0.55) // under the waterline
      plot(x + i, wy, v)
    }
  return { top, s }
}

function crew(b: Box, x: number, top: number, s: Sprite, flip: boolean, sailing: boolean, waterline: number) {
  const seed = hash(b.id)
  const deck = top + s.deck
  const color = imageColor(b)
  const SHIRTS = color === undefined ? [0xd94a3d, 0x3d6fd9, 0xf2efe6, 0x3ecf8e] : [color]
  const n = CREW[b.sprite] ?? 2
  const at = (fx: number) => x + (flip ? s.w - 1 - Math.round(fx) : Math.round(fx))
  for (let k = 0; k < n; k++) {
    const shirt = SHIRTS[(seed + k) % SHIRTS.length]!
    if (sailing) {
      // Hands on deck: walking the deck, hauling, the odd hop.
      const fx = s.w * (0.2 + 0.6 * (0.5 + 0.5 * Math.sin(clock * (0.7 + k * 0.35) + rnd(seed, k) * 6)))
      const hop = Math.sin(clock * 5 + k * 2) > 0.85 ? 1 : 0
      const step = Math.floor(clock * 6 + k) % 2
      const cx = at(fx)
      plot(cx, deck - 3 - hop, 0xf1c27d)
      plot(cx, deck - 2 - hop, shirt)
      plot(cx + (step ? 1 : -1) * 0, deck - 1 - hop, 0x2a2f36)
      if (step) plot(cx + (flip ? -1 : 1), deck - 2 - hop, 0xf1c27d) // an arm out, pulling a line
    } else if (k === 0) {
      // Idle: one sits at the stern with a fishing line in the water.
      const cx = at(s.w * 0.18)
      const dir = flip ? 1 : -1
      plot(cx, deck - 2, 0xf1c27d)
      plot(cx, deck - 1, shirt)
      for (let d = 1; d <= 3; d++) plot(cx + dir * d, deck - 2 - d, 0x8a6a40) // rod
      const tipX = cx + dir * 3
      for (let yy = deck - 5; yy <= waterline + 1; yy++) plot(tipX + dir * Math.min(2, (yy - deck + 5) / 3), yy, 0xd8dde3, 0.6)
    } else if (k === 1) {
      // …and one dozes on deck.
      const cx = at(s.w * 0.55)
      plot(cx, deck - 1, shirt)
      plot(cx + 1, deck - 1, 0xf1c27d)
      if (Math.floor(clock) % 3 === 0) plot(cx + 2, deck - 3 - (clock % 1 > 0.5 ? 1 : 0), 0xffffff, 0.8) // z
    }
  }
}

function fire(x: number, top: number, s: Sprite, seed: number) {
  const deck = top + s.deck
  for (let k = 0; k < 18; k++) {
    const age = (clock * 1.3 + rnd(seed, k)) % 1
    const fx = x + s.w * (0.2 + 0.6 * rnd(seed, k + 50)) + Math.sin(clock * 4 + k) * age * 2
    const fy = deck - age * 10
    const c = age < 0.25 ? 0xffe066 : age < 0.5 ? 0xff9a2e : age < 0.7 ? 0xd9432b : 0x4a4f57
    disc(fx, fy, age < 0.7 ? 1 : 1.5 + age, c, age < 0.7 ? 1 : 0.6 * (1 - age))
  }
}

function gull(x: number, top: number, s: Sprite, seed: number) {
  const gx = x + s.w / 2 + Math.cos(clock * 0.9 + seed) * s.w * 0.5
  const gy = top - 5 + Math.sin(clock * 1.8 + seed) * 2
  const flap = Math.sin(clock * 10) > 0 ? 1 : 0
  plot(gx, gy, 0xffffff)
  plot(gx - 1, gy - flap, 0xffffff)
  plot(gx + 1, gy - flap, 0xffffff)
  plot(gx - 2, gy - flap * 2 + 1 - 1, 0xb8c0c8)
  plot(gx + 2, gy - flap * 2 + 1 - 1, 0xb8c0c8)
}

function bubbles(x: number, top: number, s: Sprite, seed: number, many = false) {
  const n = many ? 10 : 3
  for (let k = 0; k < n; k++) {
    const age = (clock * (many ? 0.9 : 0.35) + rnd(seed, k)) % 1
    const bx = x + s.w * rnd(seed, k + 9) + Math.sin(clock * 3 + k) * 1.5
    const by = top + s.h * 0.6 - age * (many ? 30 : 22)
    if (by > H + 1) disc(bx, by, age < 0.6 ? 0.5 : 1, 0xcfefff, 0.7 * (1 - age))
  }
}

function boom(e: (typeof booms)[number]) {
  const a = clock - e.t0
  const seed = Math.round(e.t0 * 1000)
  if (a < 0.35) disc(e.x, e.y, 2 + a * (e.big ? 30 : 18), a < 0.15 ? 0xfff2b3 : 0xff9a2e, 1 - a / 0.35)
  for (let k = 0; k < (e.big ? 10 : 6); k++) {
    const ang = rnd(seed, k) * Math.PI * 2
    const r = (2 + a * 6) * (e.big ? 1.4 : 1)
    disc(e.x + Math.cos(ang) * r * 1.5, e.y + Math.sin(ang) * r - a * 6, 1.5 + a * 2.5, 0x6b717a, Math.max(0, 0.7 - a / 2))
  }
  for (let k = 0; k < 8; k++) {
    // spray
    const vx = (rnd(seed, k + 20) - 0.5) * 30
    const vy = -10 - rnd(seed, k + 30) * 18
    plot(e.x + vx * a, e.y + vy * a + 30 * a * a, 0xe6f6ff, Math.max(0, 1 - a))
  }
  if (e.big)
    for (let k = 0; k < 14; k++) {
      // planks: fly out, fall, and drift down through the water
      const vx = (rnd(seed, k + 40) - 0.5) * 40
      const vy = -14 - rnd(seed, k + 60) * 14
      const fall = e.y + vy * a + 24 * a * a
      const py = fall > H ? H + (fall - H) * 0.3 : fall
      plot(e.x + vx * Math.min(a, 1.2), py, 0x7a4a22, Math.max(0, 1 - a / 3.5))
      plot(e.x + vx * Math.min(a, 1.2) + 1, py, 0x5a3818, Math.max(0, 1 - a / 3.5))
    }
}

let placed: { box: Box; x: number; y: number; top: number; w: number }[] = []
let pageInfo = ""

function scene() {
  const sea = seaList()
  const deep = deepList()
  const spotsSea = seaSpots(sea) // decides the shore crop, so before the backdrop
  const pages = deepPages(deep)
  backdrop()
  const want = regionOf(current()?.state ?? "running") === "deep" ? selId : lastDeep
  const page = Math.max(0, pages.findIndex((p) => p.has(want)))
  pageInfo = pages.length > 1 ? `graveyard ${page + 1}/${pages.length}` : ""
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
  // The back row of wrecks first, then the front, then the sea by depth in the picture.
  draw.sort((a, b) => a.at.y - b.at.y)

  for (const { b, at, moving, to } of draw) {
    const seed = hash(b.id)
    const underwater = at.y > H + 2
    const sailing = b.state === "running"
    const pose: Pose = underwater ? "wreck" : sailing ? "sail" : "furled"
    let x = at.x
    let y = at.y
    let flip = false
    let tilt = 0
    if (moving >= 0) {
      tilt = to === "deep" ? 0.35 * Math.min(1, moving * 3) * (1 - moving) : 0
    } else if (!underwater) {
      y += Math.round(Math.sin(clock * 1.6 + (seed & 15)) * 0.8)
      if (sailing) {
        x += Math.sin(clock * 0.35 + seed) * 4
        flip = Math.cos(clock * 0.35 + seed) < 0
      }
      if (b.state === "failed") tilt = 0.18 // listing
    }
    // Moving between the sea and the graveyard, a ship changes scale along the way.
    const k = moving >= 0 ? (to === "deep" ? seaK + (deepK - seaK) * moving : deepK + (seaK - deepK) * moving) : underwater ? deepK : seaK
    const sp = look(b.sprite, pose, k)
    const { top } = drawShip(sp, pose, Math.round(x), Math.round(y), {
      flag: underwater ? undefined : imageColor(b),
      flip,
      tilt,
      murk: underwater && spotsDeep.get(b.id)?.back ? 0.3 : 0,
      sink: moving >= 0,
    })
    if (moving >= 0 && (underwater || y > H - 4)) bubbles(x, top, sp, seed, true)
    else if (underwater) bubbles(x, top, sp, seed)
    if (!underwater && moving < 0) {
      if (night > 0.3) {
        // a lantern at the stern
        const lx = Math.round(x) + (flip ? sp.w - 3 : 2)
        const ly = top + sp.deck - 2
        disc(lx, ly, 2.5, 0xffd75e, 0.25 * night * (0.85 + 0.15 * Math.sin(clock * 7 + seed)))
        plot(lx, ly, 0xffe9a8)
      }
      if (b.state === "failed") fire(x, top, sp, seed)
      else crew(b, Math.round(x), top, sp, flip, sailing, Math.round(y))
      const left = b.expiresAt ? Date.parse(b.expiresAt) - Date.now() : Infinity
      if (left > 0 && left < 10 * 60_000) gull(x, top, sp, seed)
      if (b.state !== "running" && b.state !== "failed") bubbles(x, top, sp, seed, true) // starting
    }
    lastPos.set(b.id, { x: Math.round(x), y: Math.round(y) })
    placed.push({ box: b, x: Math.round(x), y: Math.round(y), top, w: sp.w })
  }

  // Cannonballs come from behind the camera: big and close at the bottom of the screen, shrinking
  // with distance as they arc out to the ship.
  for (const shot of shots) {
    if (shot.done) continue
    const target = placed.find((p) => p.box.id === shot.id)
    const a = (clock - shot.t0) / 1.1
    const sx = W / 2
    const sy = camY + H + H * 0.15 // just under the bottom edge, where the camera is
    const tx = target ? target.x + target.w / 2 : W * 0.6
    const ty = target ? target.top + (target.y - target.top) * 0.6 : H * 0.5
    if (a < 0.2) disc(sx, camY + H, H * 0.12 * (1 + a * 4), 0xd8dde3, 0.7 - a * 3.5) // smoke off the muzzle
    if (a >= 1) {
      shot.done = true
      booms.push({ x: tx, y: ty, t0: clock, big: false })
      continue
    }
    // Depth: the ball's apparent size falls off as 1/distance, and so does its screen speed.
    const z = 1 / (1 + a * 4)
    const t = (1 - z) / (1 - 1 / 5)
    const r = Math.max(1, H * 0.16 * z)
    const bx = sx + (tx - sx) * t
    const by = sy + (ty - sy) * t - Math.sin(t * Math.PI) * H * 0.12
    disc(bx, by, r, 0x1d2025)
    if (r > 2) disc(bx - r * 0.35, by - r * 0.35, r * 0.3, 0x5b6169) // a glint, so it reads as round
  }
  for (let i = shots.length - 1; i >= 0; i--) if (shots[i]!.done) shots.splice(i, 1)
  for (const e of booms) boom(e)
  for (let i = booms.length - 1; i >= 0; i--) if (clock - booms[i]!.t0 > 4) booms.splice(i, 1)

  // the selected ship: a bobbing arrow above it
  const sel = placed.find((p) => p.box.id === selId)
  if (sel) {
    const ay = sel.top - 7 - Math.round(Math.abs(Math.sin(clock * 4)) * 2)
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
  SEA_TINT = mix(SEA_DAY, 0x0a1f4a, night)
  DEEP_TINT = mix(DEEP_DAY, 0x04101f, night)
  W = top!.columns
  H = top!.rows * 2
  if (px.length !== W * H) px = new Int32Array(W * H)

  // The camera follows the selected ship, down to the graveyard and back up.
  const box = current()
  const sel = box && lastPos.get(box.id)
  const target = !box ? 0 : moves.has(box.id) && sel ? Math.max(0, Math.min(H, sel.y - H * 0.6)) : regionOf(box.state) === "deep" ? H : 0
  camY += (target - camY) * Math.min(1, dt * 3)
  if (Math.abs(target - camY) < 0.5) camY = target

  scene()
  drawShader(frame, top!, (x, y) => px[y * W + x] ?? 0)

  // labels: every ship at sea, and the selected wreck
  for (const p of placed) {
    const isSel = p.box.id === selId
    if (regionOf(p.box.state) === "deep" && !isSel) continue
    const row = top!.y + Math.floor((p.y + 2 - camY) / 2) + 1
    if (row < top!.y || row >= top!.y + top!.rows) continue
    const bg = p.y > H ? "#0d3b45" : "#0b4f86"
    const name = truncate(p.box.name, Math.max(6, p.w + 6))
    text(frame, top!.x + Math.max(0, p.x), row, name, { fg: isSel ? "#ffe14d" : "#ffffff", bg, bold: isSel })
  }
  if (pageInfo && camY > H * 0.5) text(frame, top!.x + 1, top!.y, ` ${pageInfo} `, { fg: "#cfefff", bg: "#0d3b45" })

  // Two lines under the harbor. First: the selected ship, and the keys when there's room.
  // The keys, most useful first: as many as fit at the right of the two lines.
  const KEYS = ["[?] help", "[p] pause", "[r] raise", "[e] events", "[i] details", "[k] dive", "[←→] ship", "[q] quit"]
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
  const counts = boxes.length ? `${sea} at sea · ${boxes.length - sea} in the graveyard` : "No gups in this fleet"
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

function fireAt(id: string) {
  shots.push({ id, t0: clock })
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
  const surface = () => pick(seaList().find((b) => b.id === lastSea) ?? seaList()[0])
  if (is("down")) return dive(), true
  if (is("up")) return surface(), true
  if (is("k")) return (box && regionOf(box.state) === "deep" ? surface() : dive()), true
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
    else message = `Raise a paused or stopped gup · ${box.name} is ${box.state}`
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
    mk("gup-flagship", "l", "Running", { os: "claude-code" }),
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
