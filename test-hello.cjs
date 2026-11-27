"use strict";

/** DPAPI 往返 + Hello 可用性，不触发弹窗。 */

const assert = require("node:assert");
const { dpapiProtect, dpapiUnprotect, helloAvailability } = require("./windows-hello.cjs");

async function main() {
  const avail = await helloAvailability();
  console.log("hello.availability = " + avail.code + " (" + avail.text + ")");
  assert.strictEqual(avail.code, "Available", "本机 Hello 不可用：" + avail.text);

  const secret = Buffer.from("cyrene-keyring-dek-roundtrip-test-0123", "utf8");
  const b64 = secret.toString("base64");
  const protectedB64 = await dpapiProtect(b64);
  assert.ok(protectedB64.length > b64.length, "DPAPI 输出应比原文长（含头）");
  assert.ok(!Buffer.from(protectedB64, "base64").toString("utf8").includes("roundtrip"), "保护后不能看到原文");

  const restored = Buffer.from(await dpapiUnprotect(protectedB64), "base64");
  assert.ok(restored.equals(secret), "DPAPI 往返不一致");

  console.log("PASS DPAPI roundtrip (" + secret.length + " bytes)");
  console.log("PASS Hello availability");
}

main().catch((error) => {
  console.error("FAIL", error.message || error);
  process.exit(1);
});
