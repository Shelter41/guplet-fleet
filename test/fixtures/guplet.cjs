#!/usr/bin/env node
const assert = require("node:assert/strict")
const [group, action, ...args] = process.argv.slice(2)
const scenario = process.env.FLEET_FIXTURE

if (group === "gup" && action === "list") {
  assert.deepEqual(args, ["-o", "json"])
  if (scenario === "unauthenticated") {
    console.error("guplet: not logged in (run `guplet login`)")
    process.exit(1)
  }
  console.log(scenario === "empty" ? "null" : JSON.stringify([{ id: "gup-1", phase: "Running", size: "m", createdAt: "2026-12-01T10:00:00Z" }]))
} else if (group === "events") {
  assert.deepEqual([action, ...args], ["--gup=gup-1", "-o", "json"])
  console.log(JSON.stringify({ events: [{ id: 3 }, { id: 2 }] }))
} else if (group === "gup" && action === "desktop") {
  assert.deepEqual(args, ["stream", "-o", "json", "--", "gup-1"])
  const url = scenario === "invalid-url" ? "file:///secret" : "https://example.com/vnc?token=fixture"
  console.log(JSON.stringify({ url }))
} else {
  assert.equal(group, "gup")
  assert.ok(["pause", "stop", "start", "resume", "delete"].includes(action))
  assert.deepEqual(args, action === "delete" ? ["--", "gup-1"] : ["--wait", "--", "gup-1"])
}
