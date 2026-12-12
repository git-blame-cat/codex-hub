import { canonicalDeepSeekModelId, DEEPSEEK_CANONICAL_MODEL_ID, DEEPSEEK_FLASH_MODEL_IDS } from "../deepseek-model-profile.mjs";
import { MODEL_CAPABILITY_PROBE_VERSION } from "../model-capability-probe.mjs";
import { nonEmptyString } from "./contract.mjs";
const CUSTOM_PROVIDER_PREFIX = "custom_";
function normalizeModel(value) {
  const compatibility = value?.compatibility && typeof value.compatibility === "object"
    ? value.compatibility
    : null;
  const currentProbe = compatibility?.status === "manual" || compatibility?.status === "verified" &&
    compatibility?.probeVersion === MODEL_CAPABILITY_PROBE_VERSION;
  const protocol = ["responses", "chat"].includes(compatibility?.protocol)
    ? compatibility.protocol
    : value?.chatCompatibility ? "chat" : "responses";
  const routes = {
    default: protocol,
    imageInput: currentProbe && ["responses", "chat"].includes(compatibility?.routes?.imageInput)
      ? compatibility.routes.imageInput
      : protocol,
  };
  return {
    id: nonEmptyString(value?.id),
    displayName: nonEmptyString(value?.displayName ?? value?.id) ?? "自定义模型",
    supportsImage: currentProbe
      ? compatibility.supportsImage === true
      : value?.documentedSupportsImage === true || Boolean(value?.supportsImage),
    chatCompatibility: protocol === "chat",
    routes,
    historyMode: protocol === "chat"
      ? "chat"
      : compatibility?.historyMode === "reasoning-text-only"
        ? "reasoning-text-only"
        : "responses-full",
    // A stale probe keeps only conservative capability states. This lets an
    // upgraded runtime suppress unverified optional fields until re-detection,
    // while positive image support still requires the current probe version.
    capabilities: normalizeRuntimeCapabilities(compatibility?.capabilities),
    reasoningEfforts: Array.isArray(value?.reasoningEfforts)
      ? [...new Set(value.reasoningEfforts.map(nonEmptyString).filter(Boolean))]
      : [],
    defaultReasoningEffort: nonEmptyString(value?.defaultReasoningEffort),
  };
}

function normalizeRuntimeCapabilities(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return {
    ...value,
    transport: value.transport && typeof value.transport === "object"
      ? { ...value.transport }
      : null,
    hostedTools: value.hostedTools && typeof value.hostedTools === "object"
      ? { ...value.hostedTools }
      : {},
    nativeCustomTools: Array.isArray(value.nativeCustomTools)
      ? [...value.nativeCustomTools]
      : [],
  };
}

function customProviderId(id) {
  return `${CUSTOM_PROVIDER_PREFIX}${String(id).replace(/[^a-zA-Z0-9]/g, "").toLowerCase()}`;
}


export { customProviderId };

export function platformModels(platform) {
  const available = new Map();
  for (const raw of platform.models) {
    if (raw.selected === false) continue;
    const model = normalizeModel(raw);
    model.canonicalModelId = platform.preset === "deepseek" ? canonicalDeepSeekModelId(model.id) : model.id;
    available.set(model.id, model);
    if (platform.preset === "deepseek" && model.id === DEEPSEEK_CANONICAL_MODEL_ID) {
      for (const id of DEEPSEEK_FLASH_MODEL_IDS) available.set(id, model);
    }
  }
  return available;
}
