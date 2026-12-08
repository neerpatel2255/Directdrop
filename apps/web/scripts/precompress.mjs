import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants } from "node:zlib";

const compress = promisify(brotliCompress);
const output = "dist/assets";
const files = await readdir(output);
await Promise.all(
  files
    .filter((name) => /\.(js|css)$/.test(name))
    .map(async (name) => {
      const path = join(output, name);
      const bytes = await readFile(path);
      await writeFile(
        `${path}.br`,
        await compress(bytes, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 9 },
        }),
      );
    }),
);
