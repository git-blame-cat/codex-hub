// 1.x 独立分平台账目，响应摘要与文件游标同步提交。
export const CACHE_VERSION = 37;
export const MAX_VIEW_TURNS = 120;
export const READ_CHUNK_BYTES = 1024 * 1024;
export const MAX_ROLLOUT_METADATA_BYTES = 4 * 1024 * 1024;

const TOKEN_FIELDS = [
  "input_tokens",
  "cached_input_tokens",
  "cache_write_input_tokens",
  "output_tokens",
  "reasoning_output_tokens",
  "total_tokens",
];

const MODEL_SOURCE_PRIORITY = Object.freeze({
  thread: 1,
  "thread-settings": 1,
  "thread-response": 1,
  "thread-request": 2,
  "turn-request": 3,
  "turn-started": 3,
  usage: 3,
  completed: 3,
  generation: 3,
  "turn-response": 5,
  "turn-context": 4,
  rerouted: 6,
});

function toCamelCase(value) {
  return value.replace(/_([a-z])/g, (_match, letter) => letter.toUpperCase());
}

function positiveNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function nonNegativeNumberOrNull(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function positiveInteger(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : 0;
}

function nonEmptyString(value) {
  const text = String(value ?? "").trim();
  return text || null;
}

function parseTimestamp(value) {
  const number = Date.parse(value);
  return Number.isFinite(number) ? number : Date.now();
}

export { TOKEN_FIELDS, MODEL_SOURCE_PRIORITY, positiveNumber, positiveInteger, nonEmptyString, toCamelCase, nonNegativeNumberOrNull, parseTimestamp };
