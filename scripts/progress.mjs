import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { withFileLock } from "./file-lock.mjs";

const help = "Usage: node scripts/progress.mjs <status | record FILE | pause MAP STOP | resume | import FILE [--apply] | rebuild>";
const directory = resolve(process.env.STAR_RAIL_PROGRESS_DIR ??
  fileURLToPath(new URL("../progress/翁法罗斯/", import.meta.url)));
const statePath = join(directory, "state.json");
const overviewPath = join(directory, "收集进度.md");
const categories = ["reported", "loot", "spirits", "inGame"];
const statuses = new Set(["本次新开", "此前已收", "待核对", "待补", "跳过"]);

function object(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(label + " must be an object.");
  return value;
}

function fields(value, keys, label) {
  for (const key of Object.keys(object(value, label))) {
    if (!keys.includes(key)) throw new Error("Unknown field in " + label + ": " + key);
  }
  return value;
}

function line(value, label) {
  if (typeof value !== "string" || !value.trim() || /[\r\n]/u.test(value)) {
    throw new Error(label + " must be non-empty single-line text.");
  }
  return value.trim();
}

function counter(value, label) {
  const { opened, total } = fields(value, ["opened", "total"], label);
  if (!Number.isSafeInteger(opened) || !Number.isSafeInteger(total) || opened < 0 || opened > total) {
    throw new Error(label + " requires integers with 0 <= opened <= total.");
  }
  return { opened, total };
}

function applyPatch(state, patch, catalog) {
  fields(patch, ["maps", "regionReported", "handoff"], "record");
  const maps = Object.hasOwn(patch, "maps") ? object(patch.maps, "maps") : {};
  for (const [name, update] of Object.entries(maps)) {
    if (!catalog.has(name)) throw new Error("Unknown map: " + name);
    fields(update, ["counts", "points", "stop", "checkedAt"], name);
    const map = state.maps[name] ?? {};
    if (Object.hasOwn(update, "counts")) {
      map.counts ??= {};
      for (const [category, count] of Object.entries(fields(update.counts, categories, "counts"))) {
        map.counts[category] = counter(count, category);
      }
    }
    if (Object.hasOwn(update, "points")) {
      const points = object(update.points, "points");
      for (const [id, point] of Object.entries(points)) {
        if (line(id, "Point ID") !== id) throw new Error("Point IDs must have no surrounding spaces.");
        fields(point, ["status", "note"], "point");
        if (!statuses.has(point.status)) throw new Error("Unknown point status: " + point.status);
        if (Object.hasOwn(point, "note")) line(point.note, "Point note");
      }
      map.points = { ...map.points, ...points };
    }
    for (const key of ["stop", "checkedAt"]) {
      if (Object.hasOwn(update, key)) map[key] = line(update[key], key);
    }
    state.maps[name] = map;
  }
  if (Object.hasOwn(patch, "regionReported")) state.regionReported = counter(patch.regionReported, "regionReported");
  if (Object.hasOwn(patch, "handoff")) {
    if (patch.handoff === null) {
      state.handoff = null;
    } else {
      const { map, stop } = fields(patch.handoff, ["map", "stop"], "handoff");
      if (!catalog.has(map)) throw new Error("Unknown handoff map: " + map);
      state.handoff = { map, stop: line(stop, "Handoff stop") };
    }
  }
  return state;
}

async function load(catalog) {
  let saved;
  try {
    saved = JSON.parse(await readFile(statePath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return { version: 1, maps: {}, handoff: null };
    throw error;
  }
  const { version, ...patch } = object(saved, "state");
  if (version !== 1) throw new Error("Unsupported progress state version: " + version);
  return applyPatch({ version, maps: {}, handoff: null }, patch, catalog);
}

const countText = (count) => count ? count.opened + "/" + count.total : "待核对";
const escapeCell = (value) => value.replace(/[&<>|\\[\]\x60*_]/gu, (char) => "&#" + char.codePointAt(0) + ";");

function render(state, catalog) {
  const rows = [...catalog].map(([name, guide]) => {
    const { counts = {}, stop, checkedAt, points = {} } = state.maps[name] ?? {};
    const columns = categories.map((category) => countText(counts[category]));
    return [
      name, "[" + guide.label + "](" + guide.url + ")", ...columns,
      Object.keys(points).length, escapeCell(stop ?? "待核对"), escapeCell(checkedAt ?? ""),
    ].join(" | ");
  });
  const handoff = state.handoff ? escapeCell(state.handoff.map + " · " + state.handoff.stop) : "待登记";
  return [
    "# 翁法罗斯收集进度", "",
    "区域战利品来源计数 " + countText(state.regionReported), "",
    "当前交接 " + handoff, "",
    "| 小地图 | 攻略 | 来源战利品 | 游戏内战利品 | 贼灵 | 游戏内总计 | 登记点位 | 接续位置 | 核对时间 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map((row) => "| " + row + " |"), "",
  ].join("\n");
}

async function replaceFile(path, content) {
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temporary, content, { flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function readLegacy(markdown, catalog) {
  const maps = {};
  const warnings = [];
  const title = markdown.match(/^#\s+([^\r\n]+)/mu)?.[1].trim();
  for (const row of markdown.split(/\r?\n/u)) {
    if (!row.startsWith("|") || !row.endsWith("|")) continue;
    const cells = row.slice(1, -1).split("|").map((cell) => cell.trim());
    const [first, second, third, fourth, stop, checkedAt] = cells;
    if (catalog.has(title) && cells.length === 4 && first && statuses.has(second)) {
      const map = maps[title] ??= { points: Object.create(null) };
      const note = [third, fourth].filter(Boolean).join(" · ");
      if (Object.hasOwn(map.points, first)) warnings.push("重复点位：" + first);
      else map.points[first] = note ? { status: second, note } : { status: second };
      continue;
    }
    const name = first.match(/^\[([^\]]+)\]\(.+\)$/u)?.[1] ?? first;
    if (!catalog.has(name)) continue;
    if (cells.length !== 6 || Object.hasOwn(maps, name)) {
      warnings.push("地图行需要人工核对：" + name);
      continue;
    }
    const counts = {};
    for (const [key, value] of [["loot", second], ["spirits", third], ["inGame", fourth]]) {
      const match = value.match(/^(\d+)\s*[/／]\s*(\d+)$/u);
      if (match && Number.isSafeInteger(Number(match[2])) && Number(match[1]) <= Number(match[2])) {
        counts[key] = { opened: Number(match[1]), total: Number(match[2]) };
      } else if (value && value !== "待核对") {
        warnings.push(name + " 的计数需要人工核对：" + value);
      }
    }
    maps[name] = { counts };
    if (stop && stop !== "待核对") maps[name].stop = stop;
    if (checkedAt) maps[name].checkedAt = checkedAt;
  }
  if (!Object.keys(maps).length) warnings.push("未识别到区域总览地图行或小地图点位。");
  return { maps, warnings };
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || ["--help", "-h", "help"].includes(command)) return help;
  const valid = { status: [0], record: [1], pause: [2], resume: [0], import: [1, 2], rebuild: [0] };
  if (!Object.hasOwn(valid, command) || !valid[command].includes(args.length) ||
      (command === "import" && args.length === 2 && args[1] !== "--apply")) throw new Error(help);

  const index = await readFile(new URL("../docs/翁法罗斯攻略索引.md", import.meta.url), "utf8");
  const catalog = new Map([...index.matchAll(/^\| (.+?) \| \[(P[^\]]+)\]\((https:\/\/[^)]+)\) \|/gmu)]
    .map(([, name, label, url]) => [name, { label, url }]));
  if (!catalog.size) throw new Error("The guide index contains no maps.");

  if (command === "status") return load(catalog);
  if (command === "resume") {
    const { handoff, maps } = await load(catalog);
    return handoff ? { handoff, guide: catalog.get(handoff.map), record: maps[handoff.map] ?? {} } : { handoff };
  }

  let patch;
  let warnings;
  if (command === "record") {
    patch = JSON.parse(args[0] === "-" ? await text(process.stdin) : await readFile(args[0], "utf8"));
  }
  if (command === "pause") {
    const [map, stop] = args;
    patch = { maps: { [map]: { stop } }, handoff: { map, stop } };
  }
  if (command === "import") {
    const result = readLegacy(await readFile(args[0], "utf8"), catalog);
    patch = { maps: result.maps };
    warnings = result.warnings;
    if (!args[1]) return { preview: true, ...result };
    if (!Object.keys(result.maps).length) throw new Error(warnings.join("\n"));
  }

  await mkdir(directory, { recursive: true, mode: 0o700 });
  return withFileLock(join(directory, "progress.lock"), async () => {
    const state = await load(catalog);
    if (patch !== undefined) {
      applyPatch(state, patch, catalog);
      await replaceFile(statePath, JSON.stringify(state, null, 2) + "\n");
    }
    await replaceFile(overviewPath, render(state, catalog));
    return { overview: overviewPath, ...(warnings ? { warnings } : {}) };
  });
}

main().then((result) => {
  console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
}).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
