import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "..");
const serverRoot = path.join(projectRoot, "DeskThingServer");
const requireFromServer = createRequire(path.join(serverRoot, "package.json"));
const sharp = requireFromServer(
  path.join(
    serverRoot,
    "node_modules",
    ".pnpm",
    "sharp@0.34.5",
    "node_modules",
    "sharp",
  ),
);

const EVO_BLUE = [0x19, 0x41, 0x96];
const EVO_TEAL = [0x00, 0x96, 0xaa];
const WHITE = [0xff, 0xff, 0xff];

const rasterIcons = [
  { relativePath: "build/icon.png", style: "outline" },
  { relativePath: "build/icon2.png", style: "solid" },
  { relativePath: "resources/icon.png", style: "filled" },
  { relativePath: "resources/iconTray.png", style: "filled" },
  { relativePath: "resources/iconTrayMacSm.png", style: "filled" },
  { relativePath: "resources/iconTrayMacLg.png", style: "filled" },
];

function setColor(data, offset, color) {
  data[offset] = color[0];
  data[offset + 1] = color[1];
  data[offset + 2] = color[2];
}

function mix(left, right, amount) {
  return left.map((channel, index) =>
    Math.round(channel * (1 - amount) + right[index] * amount),
  );
}

function isGreen(r, g, b) {
  return g > r + 24 && g > b + 24;
}

function recolorPixel(data, offset, style) {
  const r = data[offset];
  const g = data[offset + 1];
  const b = data[offset + 2];
  const alpha = data[offset + 3];
  if (alpha === 0) return;

  if (isGreen(r, g, b)) {
    setColor(data, offset, EVO_TEAL);
    return;
  }

  if (style === "outline" || style === "solid") {
    setColor(data, offset, EVO_BLUE);
    return;
  }

  const maximum = Math.max(r, g, b);
  const minimum = Math.min(r, g, b);
  if (maximum - minimum <= 18) {
    const brightness = (r + g + b) / (3 * 255);
    setColor(data, offset, mix(EVO_BLUE, WHITE, brightness));
  }
}

async function recolorIcon({ relativePath, style }) {
  const iconPath = path.join(serverRoot, relativePath);
  const { data, info } = await sharp(iconPath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  for (let offset = 0; offset < data.length; offset += 4) {
    recolorPixel(data, offset, style);
  }

  await sharp(data, {
    raw: {
      width: info.width,
      height: info.height,
      channels: 4,
    },
  })
    .png({ compressionLevel: 9 })
    .toFile(`${iconPath}.evo.png`);

  const fs = await import("node:fs/promises");
  await fs.rename(`${iconPath}.evo.png`, iconPath);
  console.log(`Recolored ${relativePath}`);
}

for (const icon of rasterIcons) {
  await recolorIcon(icon);
}
