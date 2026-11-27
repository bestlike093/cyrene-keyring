"use strict";

/** 旧插件迁移：扫描清单、导入、去重、脱敏返回。 */

const assert = require("node:assert");
const plugin = require("./index.cjs");

const store = new Map();
const ipcs = {};

const ctx = {
  storage: {
    get: async (key) => (store.has(key) ? store.get(key) : null),
    set: async (key, value) => store.set(key, value),
  },
  registerTool: () => {},
  registerIpc: (name, fn) => {
    ipcs[name] = fn;
  },
  log: () => {},
};

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log("PASS " + name);
}

async function main() {
  await plugin.register(ctx);

  ok("注册了 legacyScan / legacyImport", () => {
    assert.strictEqual(typeof ipcs.legacyScan, "function");
    assert.strictEqual(typeof ipcs.legacyImport, "function");
  });

  const locked = await ipcs.legacyScan();
  ok("锁定时拒绝扫描", () => {
    assert.strictEqual(locked.ok, false);
    assert.ok(/锁定/.test(locked.message));
  });

  await ipcs.setup({ password: "correct-horse-battery" });

  const scan = await ipcs.legacyScan();
  ok("解锁后能扫描到旧数据", () => {
    assert.strictEqual(scan.ok, true);
    assert.ok(Array.isArray(scan.sources));
    assert.ok(scan.sources.length >= 5, "应有 5 个来源");
    const vault = scan.sources.find((item) => item.id === "cyrene-vault");
    assert.ok(vault && vault.count === 4, "旧保险箱应有 4 条");
    const mail = scan.sources.find((item) => item.id === "mail-send");
    assert.ok(mail && mail.count === 1, "邮箱配置应有 1 条");
  });

  ok("扫描结果不含秘密字段", () => {
    const text = JSON.stringify(scan);
    assert.ok(!text.includes("secret"), "不应出现 secret 字段");
    assert.ok(!text.includes("password"), "不应出现 password 字段");
  });

  const before = (await ipcs.state()).entries.length;
  const result = await ipcs.legacyImport();

  ok("迁移成功并返回统计", () => {
    assert.strictEqual(result.ok, true);
    assert.ok(result.added >= 5, "至少应导入 5 条，实际 " + result.added);
    assert.ok(Array.isArray(result.report));
  });

  const after = (await ipcs.state()).entries.length;
  ok("列表数量对得上", () => {
    assert.strictEqual(after, before + result.added);
  });

  const again = await ipcs.legacyImport();
  ok("再跑一次不会重复导入", () => {
    assert.strictEqual(again.ok, true);
    assert.strictEqual(again.added, 0);
    assert.ok(again.skipped >= result.added);
  });

  ok("返回值不含任何明文字段", () => {
    for (const row of result.report) {
      const keys = Object.keys(row);
      for (const key of keys) {
        assert.ok(!["password", "secret", "key", "body"].includes(key), "不应包含 " + key);
      }
    }
    const text = JSON.stringify(result);
    assert.ok(!/"password"\s*:/.test(text));
    assert.ok(!/"secret"\s*:/.test(text));
  });

  const list = (await ipcs.state()).entries;
  ok("迁移进列表的条目可读", () => {
    assert.ok(list.some((item) => item.type === "password"));
    assert.ok(list.some((item) => item.type === "api_key"));
    assert.ok(list.some((item) => item.group === "邮箱"));
    assert.ok(list.some((item) => item.group === "云服务" || item.group === "开发"));
  });

  ok("迁移来的条目默认只给面板", () => {
    for (const item of list) {
      assert.strictEqual(item.access, "panel-only", item.title + " 应该只给面板");
    }
  });

  console.log("\n" + passed + " 项全部通过");
}

main()
  .then(() => {
    plugin.unregister();
    process.exit(0);
  })
  .catch((error) => {
    console.error("测试失败：" + error.message);
    try {
      plugin.unregister();
    } catch {
      /* 忽略 */
    }
    process.exit(1);
  });
