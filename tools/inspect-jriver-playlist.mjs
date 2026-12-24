import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

const library = process.argv[2];
if (!library) throw new Error("JRiver Library directory is required");

function directField(bytes, targetId) {
  let index = 16;
  let fileId = -1;
  while (index < bytes.length) {
    if (bytes[index] === 0) {
      if (index + 4 >= bytes.length) return "";
      fileId = bytes.readUInt32LE(index + 1);
      index += 5;
    } else if (bytes[index] === 64) {
      if (index + 1 >= bytes.length) return "";
      fileId += bytes[index + 1];
      index += 2;
    } else if (bytes[index] === 128) {
      fileId += 1;
      index += 1;
    } else return "";

    if (bytes[index] !== 0) return "";
    const start = ++index;
    while (index < bytes.length && bytes[index] !== 0) index += 1;
    if (index >= bytes.length) return "";
    const value = bytes.toString("utf8", start, index++);
    if (fileId === targetId) return value;
  }
  return "";
}

function numericField(bytes, targetId) {
  let index = 16;
  let fileId = -1;
  while (index < bytes.length) {
    const operation = bytes[index++];
    if (operation === 0) {
      if (index + 4 > bytes.length) return null;
      fileId = bytes.readUInt32LE(index);
      index += 4;
    } else if (operation === 64) {
      if (index >= bytes.length) return null;
      fileId += bytes[index++];
    } else if (operation === 128) fileId += 1;
    else if (operation === 129 || operation === 1 || operation === 2) {
      index += 4;
      continue;
    } else if (operation === 65) {
      index += 5;
      continue;
    } else if (operation === 130) continue;
    else if (operation === 66) {
      index += 1;
      continue;
    } else if (operation === 8) {
      index += 3;
      continue;
    } else continue;

    if (index >= bytes.length) return null;
    const type = bytes[index++];
    let value;
    if (type === 1) {
      value = bytes.readDoubleLE(index);
      index += 8;
    } else if (type === 65) {
      value = bytes.readFloatLE(index);
      index += 4;
    } else if (type === 33) {
      value = bytes.readUInt16LE(index);
      index += 2;
    } else if (type === 49) value = bytes[index++];
    else continue;
    if (fileId === targetId) return value;
  }
  return null;
}

const playlistPath = join(library, "curplaylist.jmd");
const [playlist, names, durations, bookmarks, playlistStat] = await Promise.all([
  readFile(playlistPath),
  readFile(join(library, "field (name).jmd")),
  readFile(join(library, "field (duration).jmd")),
  readFile(join(library, "field (bookmark).jmd")),
  stat(playlistPath),
]);
const count = playlist.readUInt32LE(28);
const nextIndex = playlist.readUInt32LE(32);
const items = [];
for (let index = Math.max(0, nextIndex - 4); index < Math.min(count, nextIndex + 4); index += 1) {
  const id = playlist.readUInt32LE(36 + index * 4);
  items.push({
    index,
    id,
    name: directField(names, id),
    duration: numericField(durations, id),
    bookmark: numericField(bookmarks, id),
  });
}
console.log(JSON.stringify({ count, nextIndex, lastWriteTime: playlistStat.mtime, items }, null, 2));
