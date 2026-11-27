"use strict";

/** 用假 ctx 跑一遍完整链路：建库、加条目、列、取、锁、解锁、改、删。 */

const assert = require("node:assert");

// Node 里没有 Electron。给剪贴板一个假的，才能测「确认后复制」这条路径。
const Module = require("node:module");
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") {
    let clip = "";
    return {
      clipboard: {
        writeText: (value) => {
          clip = String(value);
        },
        readText: () => clip,
        clear: () => {
          clip = "";
        },
      },
    };
  }
  return originalLoad.apply(this, arguments);
};

const plugin = require("./index.cjs");

const store = new Map();
const tools = [];
const ipcs = {};

const ctx = {
  storage: {
    get: async (key) => (store.has(key) ? store.get(key) : null),
    set: async (key, value) => store.set(key, value),
  },
  registerTool: (tool) => tools.push(tool),
  registerIpc: (name, fn) => {
    ipcs[name] = fn;
  },
  log: () => {},
};

function tool(id) {
  const found = tools.find((item) => item.id === id);
  assert.ok(found, "没注册工具 " + id);
  return found;
}

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log("PASS " + name);
}

async function main() {
  await plugin.register(ctx);

  ok("注册了 4 个工具和完整 IPC", () => {
    assert.deepStrictEqual(
      tools.map((item) => item.id),
      ["cyrene-keyring_list", "cyrene-keyring_get", "cyrene-keyring_use", "cyrene-keyring_open"]
    );
    for (const name of ["state", "setup", "unlock", "lock", "add", "update", "remove", "reveal", "copy", "totp", "exportFile", "importFile", "changePassword", "confirmRequest", "denyRequest", "redeemToken", "helloReset"]) {
      assert.strictEqual(typeof ipcs[name], "function", "缺少 IPC " + name);
    }
  });

  let st = await ipcs.state({});
  ok("初始状态是未创建", () => {
    assert.strictEqual(st.initialized, false);
    assert.strictEqual(st.unlocked, false);
  });

  const short = await ipcs.setup({ password: "123" });
  ok("短主密码被拒绝", () => {
    assert.strictEqual(short.ok, false);
  });

  const created = await ipcs.setup({ password: "correct-horse-battery" });
  ok("建库成功", () => {
    assert.strictEqual(created.ok, true);
    assert.ok(store.get("keyringVault"), "库文件应写入存储");
    assert.ok(!JSON.stringify(store.get("keyringVault")).includes("correct-horse"), "库里不能有主密码");
    assert.ok(store.get("keyringVault").helloWrap, "应该已经用 DPAPI 包了一份 DEK");
  });

  const addedPassword = await ipcs.add({
    entry: { type: "password", title: "GitHub", username: "a@example.com", password: "p@ssw0rd", group: "dev" },
  });
  const addedTotp = await ipcs.add({
    entry: { type: "totp", title: "Cloudflare", issuer: "Cloudflare", account: "b@example.com", secret: "JBSWY3DPEHPK3PXP" },
  });
  const addedKey = await ipcs.add({
    entry: { type: "api_key", title: "DeepSeek", service: "deepseek", key: "sk-test-123456", access: "always" },
  });

  ok("添加三条不同类条目", () => {
    assert.strictEqual(addedPassword.ok, true);
    assert.strictEqual(addedTotp.ok, true);
    assert.strictEqual(addedKey.ok, true);
    assert.ok(!JSON.stringify(store.get("keyringVault")).includes("p@ssw0rd"), "库文件里不能有明文密码");
    assert.ok(!JSON.stringify(store.get("keyringVault")).includes("JBSWY3DPEHPK3PXP"), "库文件里不能有明文 secret");
  });

  st = await ipcs.state({});
  ok("状态里有三条脱敏条目", () => {
    assert.strictEqual(st.entries.length, 3);
    const password = st.entries.find((item) => item.type === "password");
    assert.strictEqual(password.password, undefined);
    assert.ok(!JSON.stringify(st).includes("p@ssw0rd"));
  });

  const listed = await tool("cyrene-keyring_list").execute({});
  ok("list 工具不含秘密", () => {
    assert.ok(listed.includes("GitHub"));
    assert.ok(!listed.includes("p@ssw0rd"));
    assert.ok(!listed.includes("JBSWY3DPEHPK3PXP"));
  });

  const denied = await tool("cyrene-keyring_get").execute({ id: addedPassword.id, reason: "测试" });
  ok("password 默认拒绝 Agent", () => {
    assert.ok(denied.includes("只给面板"));
    assert.ok(!denied.includes("p@ssw0rd"));
  });

  const code = await tool("cyrene-keyring_get").execute({ id: addedTotp.id, reason: "测试" });
  ok("totp 只返回引用，不返回验证码", () => {
    assert.ok(code.includes("secret://" + addedTotp.id));
    assert.ok(!/\d{3} \d{3}/.test(code), "实际输出：" + code);
    assert.ok(!code.includes("JBSWY3DPEHPK3PXP"), "不能返回 secret");
  });

  const useRes = await tool("cyrene-keyring_use").execute({ id: addedTotp.id, reason: "测试请求" });
  const stPending = await ipcs.state({});
  ok("use 工具只发请求，不返回明文", () => {
    assert.ok(useRes.includes("待确认"));
    assert.ok(!useRes.includes("JBSWY3DPEHPK3PXP"));
    assert.strictEqual(stPending.pending.length, 1);
    assert.strictEqual(stPending.pending[0].purpose, "totp");
  });

  const confirmed = await ipcs.confirmRequest({ id: stPending.pending[0].id });
  ok("面板确认后发一次性令牌并返回值", () => {
    assert.strictEqual(confirmed.ok, true);
    assert.ok(/^\d{3} \d{3}$/.test(confirmed.value), "实际输出：" + confirmed.value);
    assert.ok(!confirmed.value.includes("JBSWY3DPEHPK3PXP"));
  });

  const key = await tool("cyrene-keyring_get").execute({ id: addedKey.id, reason: "测试" });
  ok("api_key 只返回引用，不返回 Key", () => {
    assert.ok(key.includes("secret://" + addedKey.id));
    assert.ok(!key.includes("sk-test-123456"), "实际输出：" + key);
  });

  const useKeyFirst = await tool("cyrene-keyring_use").execute({ id: addedKey.id, reason: "会话授权前" });
  const stKeyPending = await ipcs.state({});
  ok("session 档位未授权时仍要确认", () => {
    assert.ok(useKeyFirst.includes("待确认"));
    assert.strictEqual(stKeyPending.pending.length, 1);
    assert.strictEqual(stKeyPending.pending[0].access, "session");
    assert.deepStrictEqual(stKeyPending.sessionGranted, []);
  });

  const remembered = await ipcs.confirmRequest({ id: stKeyPending.pending[0].id, remember: true });
  const stGranted = await ipcs.state({});
  ok("勾选本次解锁后，条目进入免确认名单", () => {
    assert.strictEqual(remembered.ok, true);
    assert.ok(remembered.message.includes("本次解锁"));
    assert.deepStrictEqual(stGranted.sessionGranted, [addedKey.id]);
  });

  const useKeySecond = await tool("cyrene-keyring_use").execute({ id: addedKey.id, reason: "会话授权后" });
  const stAfterGrant = await ipcs.state({});
  ok("免确认后 use 直接执行，不再排队，也不回明文", () => {
    assert.ok(useKeySecond.includes("本次解锁内免确认"));
    assert.ok(!useKeySecond.includes("sk-test-123456"));
    assert.strictEqual(stAfterGrant.pending.length, 0);
  });

  const addedPlain = await ipcs.add({
    entry: { type: "api_key", title: "OneShot", service: "test", key: "sk-plain-999", access: "plaintext" },
  });
  const plainRes = await tool("cyrene-keyring_use").execute({ id: addedPlain.id, reason: "明文直读" });
  const stPlain = await ipcs.state({});
  ok("plaintext 档位不进待确认区，直接回明文", () => {
    assert.ok(plainRes.includes("明文直读"));
    assert.ok(plainRes.includes("sk-plain-999"), "实际输出：" + plainRes);
    assert.strictEqual(stPlain.pending.length, 0);
  });
  await ipcs.remove({ id: addedPlain.id });

  const locked = await ipcs.lock({});
  st = await ipcs.state({});
  ok("锁定后列表清空", () => {
    assert.strictEqual(locked.ok, true);
    assert.strictEqual(st.unlocked, false);
    assert.strictEqual(st.entries.length, 0);
    assert.deepStrictEqual(st.sessionGranted, [], "锁定后本次解锁授权应一并清空");
  });

  const stillLocked = await tool("cyrene-keyring_list").execute({});
  ok("锁定时工具拒绝", () => {
    assert.ok(stillLocked.includes("已锁定"));
  });

  const wrong = await ipcs.unlock({ password: "wrong-password" });
  ok("错密码被拒绝", () => {
    assert.strictEqual(wrong.ok, false);
  });

  const unlocked = await ipcs.unlock({ password: "correct-horse-battery" });
  st = await ipcs.state({});
  ok("解锁后条目还在", () => {
    assert.strictEqual(unlocked.ok, true);
    assert.strictEqual(st.unlocked, true);
    assert.strictEqual(st.entries.length, 3);
  });

  const updated = await ipcs.update({ id: addedPassword.id, entry: { title: "GitHub 主账号", password: "" } });
  const revealed = await ipcs.reveal({ id: addedPassword.id });
  ok("编辑留空的秘密字段不覆盖原值", () => {
    assert.strictEqual(updated.ok, true);
    assert.strictEqual(revealed.ok, true);
    assert.strictEqual(revealed.entry.title, "GitHub 主账号");
    assert.strictEqual(revealed.entry.password, "p@ssw0rd", "留空不应清掉密码");
  });

  const removed = await ipcs.remove({ id: addedKey.id });
  st = await ipcs.state({});
  ok("删除条目", () => {
    assert.strictEqual(removed.ok, true);
    assert.strictEqual(st.entries.length, 2);
  });

  // 自动锁设置：默认 5 分钟，0 表示只保留主动锁定和关闭宿主
  const stDefaultSettings = await ipcs.state({});
  ok("无操作锁默认 5 分钟", () => {
    assert.strictEqual(stDefaultSettings.settings.idleLockMs, 300000);
    assert.strictEqual(stDefaultSettings.idleMs, 300000);
  });

  const idleOff = await ipcs.setSettings({ idleLockMs: 0 });
  const stIdleOff = await ipcs.state({});
  ok("无操作锁可以关掉", () => {
    assert.strictEqual(idleOff.ok, true);
    assert.strictEqual(idleOff.settings.idleLockMs, 0);
    assert.strictEqual(stIdleOff.settings.idleLockMs, 0);
    assert.strictEqual(stIdleOff.idleMs, 0);
  });

  const idleBad = await ipcs.setSettings({ idleLockMs: 30000 });
  ok("无操作锁拒绝小于 1 分钟的值", () => {
    assert.strictEqual(idleBad.ok, false);
  });

  const idleBack = await ipcs.setSettings({ idleLockMs: 900000 });
  ok("无操作锁可以设成 15 分钟", () => {
    assert.strictEqual(idleBack.ok, true);
    assert.strictEqual(idleBack.settings.idleLockMs, 900000);
  });

  // Hello 路径：绕过主密码，用 DPAPI 解出 DEK 再开库
  await ipcs.lock({});
  const { dpapiUnprotect } = require("./windows-hello.cjs");
  const { openWithDek } = require("./crypto-store.cjs");
  const saved = store.get("keyringVault");
  const dekB64 = await dpapiUnprotect(saved.helloWrap);
  const opened = openWithDek(saved, Buffer.from(dekB64, "base64"));
  ok("Hello 路径能解开同一个库", () => {
    assert.strictEqual(opened.entries.length, 2);
    assert.ok(opened.entries.some((entry) => entry.title === "Cloudflare"));
  });

  const audit = await ipcs.audit({ limit: 50 });
  ok("审计里没有明文", () => {
    assert.ok(Array.isArray(audit) && audit.length > 0);
    const raw = JSON.stringify(audit);
    assert.ok(!raw.includes("p@ssw0rd"));
    assert.ok(!raw.includes("JBSWY3DPEHPK3PXP"));
  });

  plugin.unregister();
  console.log("\nPASS " + passed + " checks");
}

main().catch((error) => {
  console.error("FAIL", error);
  process.exit(1);
});
