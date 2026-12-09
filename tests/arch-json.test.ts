import { describe, expect, it } from "vitest";
import { ratchet, reportFixed } from "./arch-lib.ts";
import { HAND_ATOMIC_WRITES, JSON_WRITES, PLAIN_JSON_WRITES } from "./arch-baseline.ts";
import { handAtomicWrites, jsonWrites, plainJsonWrites } from "./arch-rules.ts";

/**
 * 写 JSON 文件一律走 src/server/base/json-file.ts 的 jsonFile（原子写、按文件串行、校验、版本号、坏文件留副本）。
 * 现有的散写在基线里，只许减少。
 */
describe("JSON 文件只经底座写", () => {
  it("没有新的 writeFile(…, JSON.stringify(…))", () => {
    const { over, fixed } = ratchet(jsonWrites(), JSON_WRITES);
    reportFixed("散写 JSON", fixed);
    expect(over, "用 jsonFile({ path, schema, fallback }) 读写；只是追加日志的，在改动说明里讲清楚").toEqual([]);
  });
});

describe("JSON 文件不直接写在正式文件上", () => {
  it("没有新的「writeFile 直接写正式的 .json」：写到一半被打断，盘上就剩半个文件（chat.json 变 0 字节那次）", () => {
    const { over, fixed } = ratchet(plainJsonWrites(), PLAIN_JSON_WRITES);
    reportFixed("直接写正式 JSON", fixed);
    expect(over, "用 jsonFile，或 src/server/base/json-file.ts 的 writeAtomic（先写临时文件再改名）").toEqual([]);
  });
});

describe("原子写只有一种", () => {
  it("没有新的手写「临时文件 + 改名」：用 src/server/base/json-file.ts 的 writeAtomic（或 jsonFile）", () => {
    const { over, fixed } = ratchet(handAtomicWrites(), HAND_ATOMIC_WRITES);
    reportFixed("手写的原子写", fixed);
    expect(over, "writeAtomic(path, data, mode?) 或同步的 writeAtomicSync；它用自己独有的临时名，出错时删掉").toEqual([]);
  });
});
