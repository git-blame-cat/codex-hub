import { panelSocket, query } from "./instances/local.mjs";
const op = process.argv[2] === "read-quota" ? "quota" : "status";
try {
  const result = await query(panelSocket, { op });
  console.log(JSON.stringify(result, null, 2));
} catch {
  console.error("尚未连接到本机 1.x 面板");
  process.exitCode = 1;
}
