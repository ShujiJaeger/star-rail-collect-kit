import { open, unlink } from "node:fs/promises";

export async function withFileLock(path, run) {
  let lock;
  try {
    lock = await open(path, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST") throw new Error(`Operation in progress or lock left behind: ${path}`);
    throw error;
  }

  try {
    await lock.writeFile(`${process.pid}\n`);
    return await run();
  } finally {
    try {
      await lock.close();
    } finally {
      await unlink(path);
    }
  }
}
