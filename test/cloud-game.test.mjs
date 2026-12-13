import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { runCloudGame } from "../scripts/cloud-game.mjs";
import { withDevTools } from "../scripts/headless_camera.mjs";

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

test("session commands serialize input, and failures release the lock", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "star-rail-session-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const pressed = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const events = [];
  const operations = {
    browserEndpoint: async () => ({ socket: "browser" }),
    gameSocket: async () => "tab",
    withDevTools: async (_socket, run) => run(async (_method, event) => {
      events.push(event.type);
      if (event.type === "rawKeyDown" && event.code === "KeyW") {
        pressed.resolve();
        await finish.promise;
      }
    }),
  };

  const first = runCloudGame(["key", "w", "0"], operations, directory);
  await pressed.promise;
  try {
    await assert.rejects(runCloudGame(["stop"], operations, directory), /Operation in progress/);
    await assert.rejects(runCloudGame(["key", "a", "0"], operations, directory), /Operation in progress/);
  } finally {
    finish.reject(new Error("Connection failed"));
    await assert.rejects(first, /Connection failed/);
  }
  assert.deepEqual(events, ["rawKeyDown", "keyUp"]);
  await assert.rejects(runCloudGame(["click", " ", "2"], operations, directory), /x must be an integer/);
  await runCloudGame(["key", "a", "0"], operations, directory);
  const lock = join(directory, "session.lock");
  await writeFile(lock, "1234\n");
  await assert.rejects(runCloudGame(["key", "a", "0"], operations, directory), /lock left behind/);
  await unlink(lock);
  await runCloudGame(["key", "a", "0"], operations, directory);
});

test("status distinguishes the player from a disconnected page using DOM text", async () => {
  let text = "";
  const document = {
    body: { get innerText() { return text; } },
    querySelector: (selector) => selector.endsWith("event-layer") ? {} : null,
    hasFocus: () => true,
  };
  const operations = {
    browserEndpoint: async () => ({}),
    gameSocket: async () => "tab",
    withDevTools: async (_socket, run) => run(null, (expression) => runInNewContext(expression, { document })),
  };
  assert.equal((await runCloudGame(["status"], operations)).state, "player");
  text = "连接中断";
  assert.equal((await runCloudGame(["status"], operations)).state, "disconnected");
});

test("DevTools bounds handshake and command waits and closes the socket", async () => {
  class FakeSocket extends EventTarget {
    closed = false;
    send() {}
    close() { this.closed = true; }
  }

  for (const open of [false, true]) {
    const socket = new FakeSocket();
    if (open) queueMicrotask(() => socket.dispatchEvent(new Event("open")));
    await assert.rejects(withDevTools("mock", (send) => send("Runtime.evaluate"), {
      connect: () => socket, timeoutMs: 20,
    }), open ? /Runtime.evaluate timed out/ : /connection timed out/);
    assert.equal(socket.closed, true);
  }
});
