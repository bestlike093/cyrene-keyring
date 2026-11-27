"use strict";

/** 条目模型：校验、默认值、脱敏视图。 */

const assert = require("node:assert");
const {
  normalizeEntry,
  publicView,
  listView,
  secretOf,
  sortEntries,
} = require("./entries.cjs");

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log("PASS " + name);
}

ok("密码条目规范化", () => {
  const entry = normalizeEntry({
    type: "password",
    username: "  a@example.com ",
    password: "p@ssw0rd",
    url: "https://github.com",
  });
  assert.strictEqual(entry.username, "a@example.com");
  assert.strictEqual(entry.title, "a@example.com", "没给标题时用账号兜底");
  assert.strictEqual(entry.access, "panel-only", "密码默认只给面板");
  assert.ok(entry.id, "应生成 id");
});

ok("TOTP 条目规范化", () => {
  const entry = normalizeEntry({
    type: "totp",
    secret: " jbsw y3dp ehpk 3pxp ",
    issuer: "GitHub",
    account: "a@example.com",
    digits: 6,
    period: 30,
  });
  assert.strictEqual(entry.secret, "JBSWY3DPEHPK3PXP", "secret 应去空格并大写");
  assert.strictEqual(entry.algorithm, "sha1");
  assert.strictEqual(entry.title, "GitHub");
  assert.strictEqual(entry.access, "session", "验证码默认本次解锁免确认");
});

ok("TOTP 8 位与 SHA256", () => {
  const entry = normalizeEntry({
    type: "totp",
    secret: "KRSXG5CTMVRXEZLU",
    digits: 8,
    period: 60,
    algorithm: "SHA256",
  });
  assert.strictEqual(entry.digits, 8);
  assert.strictEqual(entry.period, 60);
  assert.strictEqual(entry.algorithm, "sha256");
});

ok("TOTP 非法 secret 被拒绝", () => {
  assert.throws(() => normalizeEntry({ type: "totp", secret: "abc!" }), /Base32/);
  assert.throws(() => normalizeEntry({ type: "totp", secret: "ABC" }), /太短/);
  assert.throws(() => normalizeEntry({ type: "totp", secret: "" }), /不能为空/);
});

ok("TOTP 非法位数与周期被拒绝", () => {
  assert.throws(
    () => normalizeEntry({ type: "totp", secret: "JBSWY3DPEHPK3PXP", digits: 7 }),
    /6 或 8/
  );
  assert.throws(
    () => normalizeEntry({ type: "totp", secret: "JBSWY3DPEHPK3PXP", period: 5 }),
    /10–300/
  );
  assert.throws(
    () => normalizeEntry({ type: "totp", secret: "JBSWY3DPEHPK3PXP", algorithm: "md5" }),
    /SHA1/
  );
});

ok("API Key 条目规范化", () => {
  const entry = normalizeEntry({ type: "api_key", key: " sk-test ", service: "deepseek" });
  assert.strictEqual(entry.key, "sk-test");
  assert.strictEqual(entry.title, "deepseek");
  assert.strictEqual(entry.access, "session");
});

ok("笔记条目规范化", () => {
  const entry = normalizeEntry({ type: "note", title: "恢复码", body: "abc-def-ghi" });
  assert.strictEqual(entry.body, "abc-def-ghi");
  assert.strictEqual(entry.access, "panel-only", "笔记默认只给面板");
});

ok("非法类型与空秘密被拒绝", () => {
  assert.throws(() => normalizeEntry({ type: "cookie", title: "x" }), /类型/);
  assert.throws(() => normalizeEntry({ type: "password", password: "" }), /密码不能为空/);
  assert.throws(() => normalizeEntry({ type: "api_key", key: "" }), /Key 不能为空/);
  assert.throws(() => normalizeEntry({ type: "note", body: "  " }), /笔记内容不能为空/);
});

ok("编辑保留 id 与创建时间", () => {
  const entry = normalizeEntry(
    { id: "fixed-id", type: "note", title: "旧标题", body: "x", createdAt: 100 },
    { now: 200 }
  );
  assert.strictEqual(entry.id, "fixed-id");
  assert.strictEqual(entry.createdAt, 100);
  assert.strictEqual(entry.updatedAt, 200);
});

ok("publicView 不含任何秘密", () => {
  const password = normalizeEntry({
    type: "password",
    username: "a@example.com",
    password: "p@ssw0rd",
  });
  const view = publicView(password);
  assert.strictEqual(view.password, undefined);
  assert.ok(!JSON.stringify(view).includes("p@ssw0rd"));
  assert.strictEqual(view.hasSecret, true);
  assert.strictEqual(view.hint, "p@••••rd");

  const totp = normalizeEntry({ type: "totp", secret: "JBSWY3DPEHPK3PXP" });
  const totpView = publicView(totp);
  assert.strictEqual(totpView.secret, undefined);
  assert.ok(!JSON.stringify(totpView).includes("JBSWY3DPEHPK3PXP"));

  const key = normalizeEntry({ type: "api_key", key: "sk-1234567890" });
  assert.ok(!JSON.stringify(publicView(key)).includes("sk-1234567890"));

  const note = normalizeEntry({ type: "note", body: "秘密正文" });
  const noteView = publicView(note);
  assert.strictEqual(noteView.body, undefined);
  assert.ok(!JSON.stringify(noteView).includes("秘密正文"));
});

ok("listView 更轻且不含秘密", () => {
  const entry = normalizeEntry({
    type: "password",
    username: "a@example.com",
    password: "p@ssw0rd",
    group: "dev",
  });
  const view = listView(entry);
  assert.strictEqual(view.username, "a@example.com");
  assert.strictEqual(view.group, "dev");
  assert.strictEqual(view.password, undefined);
  assert.strictEqual(view.createdAt, undefined, "列表不需要创建时间");
});

ok("secretOf 按类型取对字段", () => {
  assert.strictEqual(
    secretOf(normalizeEntry({ type: "password", password: "p" })),
    "p"
  );
  assert.strictEqual(
    secretOf(normalizeEntry({ type: "totp", secret: "JBSWY3DPEHPK3PXP" })),
    "JBSWY3DPEHPK3PXP"
  );
  assert.strictEqual(
    secretOf(normalizeEntry({ type: "api_key", key: "k" })),
    "k"
  );
  assert.strictEqual(
    secretOf(normalizeEntry({ type: "note", body: "b" })),
    "b"
  );
});

ok("排序按分组再按标题", () => {
  const list = [
    normalizeEntry({ type: "note", title: "乙", body: "x", group: "b" }),
    normalizeEntry({ type: "note", title: "甲", body: "x", group: "a" }),
    normalizeEntry({ type: "note", title: "丙", body: "x" }),
  ];
  const sorted = sortEntries(list);
  assert.strictEqual(sorted[0].title, "甲");
  assert.strictEqual(sorted[1].title, "乙");
  assert.strictEqual(sorted[2].title, "丙");
});

ok("旧 always 权限迁移为 session", () => {
  const entry = normalizeEntry({
    type: "api_key",
    title: "旧条目",
    key: "sk-old",
    access: "always",
  });
  assert.strictEqual(entry.access, "session");
});

ok("四档权限都能保存", () => {
  for (const access of ["panel-only", "ask", "session", "plaintext"]) {
    const entry = normalizeEntry({ type: "api_key", key: "sk-x", access });
    assert.strictEqual(entry.access, access);
  }
});

ok("未知权限回落到类型默认值", () => {
  const password = normalizeEntry({ type: "password", password: "p", access: "nonsense" });
  assert.strictEqual(password.access, "panel-only");
  const key = normalizeEntry({ type: "api_key", key: "k", access: "nonsense" });
  assert.strictEqual(key.access, "session");
});

console.log("\nPASS " + passed + " checks");
