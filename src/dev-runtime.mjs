import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

export async function loadDevWidget(root) {
  // A fresh module graph avoids retaining cached child imports after a feature edit.
  // Read the complete snapshot before importing, and remove it after ESM linking.
  const sources = [["widget.mjs", await readFile(join(root, "src", "widget.mjs"))]];
  async function visit(relative) {
    const entries = await readdir(join(root, "src", relative), { withFileTypes: true });
    for (const entry of entries) {
      const path = join(relative, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) sources.push([path, await readFile(join(root, "src", path))]);
    }
  }
  await visit("widget");
  const snapshot = await mkdtemp(join(tmpdir(), "codex-quota-widget-"));
  let widget;
  try {
    for (const [relative, content] of sources) {
      const path = join(snapshot, relative);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
    }
    widget = await import(pathToFileURL(join(snapshot, "widget.mjs")).href);
  } finally {
    await rm(snapshot, { recursive: true, force: true });
  }
  for (const name of [
    "widgetInstallExpression", "widgetClaimActionExpression", "widgetRuntimeVersionExpression",
    "widgetUpdateExpressionJson", "widgetTokenUsageDeltaUpdateExpressionJson",
  ]) {
    if (typeof widget[name] !== "function") throw new Error(`页面模块缺少 ${name}`);
  }
  if (!Number.isInteger(widget.WIDGET_RUNTIME_VERSION)) throw new Error("页面模块版本无效");
  return widget;
}
