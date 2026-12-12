import packageJson from "../../package.json" with { type: "json" };
import { isSea } from "node:sea";

export const APP_DISPLAY_VERSION = packageJson.version + (isSea() ? "" : ".dev");
export const WIDGET_HEALTH_CHECK_MS = 15_000;
export const TOKEN_USAGE_STABILITY_GRACE_MS = 5_000;
