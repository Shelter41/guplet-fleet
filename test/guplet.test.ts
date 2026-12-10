import assert from "node:assert/strict"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

process.env.GUPLET_BIN = fileURLToPath(new URL("./fixtures/guplet.cjs", import.meta.url))
const { listGups, listEvents, changeGup, desktopUrl, submarineSize } = await import("../guplet.ts")

test("fleet JSON preserves phase and accepts a null list from the CLI", async () => {
  const items = await listGups()
  assert.equal(items[0]?.id, "gup-1")
  assert.equal(items[0]?.phase, "Running")
  process.env.FLEET_FIXTURE = "empty"
  assert.deepEqual(await listGups(), [])
  delete process.env.FLEET_FIXTURE
})

test("a CLI authentication failure is actionable", async () => {
  process.env.FLEET_FIXTURE = "unauthenticated"
  await assert.rejects(listGups, /not logged in/)
  delete process.env.FLEET_FIXTURE
})

test("events are read oldest first for the panel", async () => {
  assert.deepEqual((await listEvents("gup-1")).map((event) => event.id), [2, 3])
})

test("lifecycle actions use guplet gup verbs and wait for target phases", async () => {
  for (const action of ["pause", "resume", "stop", "start", "delete"] as const) {
    await changeGup(action, "gup-1")
  }
})

test("desktop accepts HTTP(S) links and rejects other schemes", async () => {
  assert.equal((await desktopUrl("gup-1")).hostname, "example.com")
  process.env.FLEET_FIXTURE = "invalid-url"
  await assert.rejects(desktopUrl("gup-1"), /valid desktop URL/)
  delete process.env.FLEET_FIXTURE
})

test("submarine sizes support catalogue and custom gups", () => {
  const gup = { id: "gup-1", phase: "Running", createdAt: "2026-12-01T10:00:00Z" }
  assert.equal(submarineSize({ ...gup, size: "xs" }), "small")
  assert.equal(submarineSize({ ...gup, size: "m4" }), "large")
  assert.equal(submarineSize({ ...gup, size: "custom", vcpu: 8 }), "xlarge")
  assert.equal(submarineSize({ ...gup, size: "custom", memoryMiB: 6144 }), "large")
})
