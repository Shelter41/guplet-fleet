import { execFile } from "node:child_process"
import { promisify } from "node:util"

const exec = promisify(execFile)
export const gupletBin = process.env.GUPLET_BIN || "guplet"

export interface Gup {
  id: string
  phase: string
  os?: string
  image?: string
  size?: string
  vcpu?: number
  memoryMiB?: number
  diskGiB?: number
  location?: string
  createdAt: string
  pausedAt?: string
  expiresAt?: string
  deleteAt?: string
  expired?: boolean
  archived?: boolean
  message?: string
}

export interface FleetEvent {
  id: number
  type: string
  severity: string
  createdAt: string
  message: string
}

export type Action = "pause" | "stop" | "start" | "resume" | "delete"

export const plain = (value: string) => value.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim()

async function cli(args: string[], timeout = 20_000): Promise<string> {
  try {
    const { stdout } = await exec(gupletBin, args, { timeout, maxBuffer: 8 << 20 })
    return stdout
  } catch (error) {
    const failure = error as Error & { code?: string; stderr?: string; killed?: boolean }
    if (failure.code === "ENOENT") throw new Error("guplet CLI unavailable. Install it or set GUPLET_BIN.")
    if (failure.killed) throw new Error("guplet CLI timed out")
    throw new Error(plain(failure.stderr?.trim().split("\n").at(-1) || "guplet CLI returned an error"))
  }
}

export async function listGups(): Promise<Gup[]> {
  const list = JSON.parse(await cli(["gup", "list", "-o", "json"]))
  if (list === null) return []
  if (!Array.isArray(list) || list.some((gup) => typeof gup?.id !== "string" || typeof gup.phase !== "string")) {
    throw new Error("unexpected fleet response from guplet gup list")
  }
  return list
}

export async function listEvents(id: string): Promise<FleetEvent[]> {
  const { events } = JSON.parse(await cli(["events", `--gup=${id}`, "-o", "json"])) as { events: FleetEvent[] | null }
  return (events ?? []).reverse()
}

export async function changeGup(action: Action, id: string) {
  const wait = action === "delete" ? [] : ["--wait"]
  await cli(["gup", action, ...wait, "--", id], action === "delete" ? 20_000 : 195_000)
}

export async function desktopUrl(id: string): Promise<URL> {
  const output = await cli(["gup", "desktop", "stream", "-o", "json", "--", id])
  // The desktop URL carries a credential. A parser error can include its input.
  try {
    const url = new URL(JSON.parse(output).url)
    if (url.protocol === "https:" || url.protocol === "http:") return url
  } catch {}
  throw new Error("guplet did not return a valid desktop URL")
}

export function submarineSize(gup: Gup): string {
  if (gup.size === "xs" || gup.size === "s") return "small"
  if (gup.size === "m") return "default"
  if (gup.size === "m4" || gup.size === "l") return "large"
  if (gup.size === "xl" || (gup.vcpu ?? 0) > 4 || (gup.memoryMiB ?? 0) > 8192) return "xlarge"
  if ((gup.vcpu ?? 0) >= 4 || (gup.memoryMiB ?? 0) > 4096) return "large"
  if (gup.memoryMiB && gup.memoryMiB <= 2048) return "small"
  return "default"
}
