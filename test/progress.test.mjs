import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../scripts/progress.mjs", import.meta.url));
const map = "创世涡心";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "star-rail-progress-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const run = (args, input) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      input, encoding: "utf8",
      env: { ...process.env, STAR_RAIL_PROGRESS_DIR: directory },
      timeout: 5000,
    });
    assert.ifError(result.error);
    return result;
  };
  const ok = (args, input) => {
    const result = run(args, input);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  return { directory, run, ok, overview: join(directory, "收集进度.md") };
}

test("record, repeat, pause, resume and rebuild preserve the same progress", async (t) => {
  const { ok, overview } = await fixture(t);
  const record = JSON.stringify({
    maps: { [map]: { counts: { reported: { opened: 1, total: 3 } }, points: { P1: { status: "本次新开" } } } },
  });
  for (let attempt = 0; attempt < 2; attempt++) ok(["record", "-"], record);
  ok(["pause", map, "标记 | 北侧"]);
  const { handoff, record: mapRecord } = ok(["resume"]);
  assert.deepEqual(handoff, { map, stop: "标记 | 北侧" });
  assert.deepEqual(mapRecord.counts, { reported: { opened: 1, total: 3 } });
  assert.deepEqual(mapRecord.points, { P1: { status: "本次新开" } });
  const before = await readFile(overview, "utf8");
  assert.equal(before.split("\n").filter((row) => row.includes("bilibili.com/video/")).length, 20);
  assert.match(before, /标记 &#124; 北侧/);
  await unlink(overview);
  ok(["rebuild"]);
  assert.equal(await readFile(overview, "utf8"), before);
});

test("legacy previews are read-only and preserve source files", async (t) => {
  const { directory, ok } = await fixture(t);
  const legacy = join(directory, "README.md");
  const original = "| [" + map + "](legacy.md) | 1/3 | 0/1 | 1/4 | 北门 | 2026-01-01 |\n";
  await writeFile(legacy, original);
  const preview = ok(["import", legacy]);
  assert.equal(preview.preview, true);
  assert.deepEqual(preview.maps[map].counts.loot, { opened: 1, total: 3 });
  assert.deepEqual(ok(["status"]).maps, {});
  ok(["import", legacy, "--apply"]);
  assert.equal(ok(["status"]).maps[map].stop, "北门");
  assert.equal(await readFile(legacy, "utf8"), original);

  const individual = join(directory, "legacy.md");
  await writeFile(individual, "# " + map + "\n\n| P5 / 03:01 | 待补 | 二层 | 北门钥匙 |\n");
  ok(["import", individual, "--apply"]);
  assert.deepEqual(ok(["status"]).maps[map].points["P5 / 03:01"], { status: "待补", note: "二层 · 北门钥匙" });
});

test("locked and invalid writes preserve state, and a failed overview can be rebuilt", async (t) => {
  const { directory, overview, run, ok } = await fixture(t);
  const valid = JSON.stringify({ maps: { [map]: { counts: { loot: { opened: 1, total: 3 } } } } });
  const invalid = JSON.stringify({ maps: { [map]: { counts: { loot: { opened: 4, total: 3 } } } } });
  const lock = join(directory, "progress.lock");
  await writeFile(lock, "1234\n");
  const conflict = run(["record", "-"], valid);
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /Operation in progress/);
  await unlink(lock);
  assert.equal(run(["record", "-"], invalid).status, 1);
  assert.deepEqual(ok(["status"]).maps, {});
  await mkdir(overview);
  assert.equal(run(["record", "-"], valid).status, 1);
  assert.deepEqual(ok(["status"]).maps[map].counts.loot, { opened: 1, total: 3 });
  await rmdir(overview);
  ok(["rebuild"]);
  assert.match(await readFile(overview, "utf8"), /1\/3/);
});
