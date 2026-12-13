import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../scripts/cloud-game.mjs", import.meta.url));

test("cloud-game CLI is usable with a fresh, offline profile", async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), "star-rail-cli-"));
  t.after(() => rm(stateDir, { recursive: true, force: true }));

  const run = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
      env: { ...process.env, STAR_RAIL_STATE_DIR: stateDir },
      timeout: 5000,
    });
    assert.ifError(result.error);
    return result;
  };

  await t.test("help and invalid commands", () => {
    const help = run("--help");
    assert.equal(help.status, 0);
    assert.match(help.stdout, /Usage:/);
    for (const args of [["unknown"], ["status", "extra"]]) {
      const invalid = run(...args);
      assert.equal(invalid.status, 1);
      assert.match(invalid.stderr, /Usage:/);
    }
  });

  await t.test("status and stop report a stopped browser", () => {
    for (const command of ["status", "stop"]) {
      const result = run(command);
      assert.equal(result.status, 0);
      assert.deepEqual(JSON.parse(result.stdout), { running: false });
    }
  });
});
