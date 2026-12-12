import { promisify } from "node:util";
import { brotliDecompress, gunzip, inflate, zstdDecompress } from "node:zlib";
import { timingSafeEqual } from "node:crypto";

const MAX_REQUEST_BYTES = 128 * 1024 * 1024;

const REQUEST_DECODERS = new Map([
  ["gzip", promisify(gunzip)],
  ["x-gzip", promisify(gunzip)],
  ["deflate", promisify(inflate)],
  ["br", promisify(brotliDecompress)],
  ["zstd", promisify(zstdDecompress)],
]);

function safeTokenEqual(value, expected) {
  const left = Buffer.from(nonEmptyString(Array.isArray(value) ? value[0] : value) ?? "");
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function nonEmptyString(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return text || null;
}

export { nonEmptyString, safeTokenEqual, httpError, MAX_REQUEST_BYTES, REQUEST_DECODERS };
