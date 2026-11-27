"use strict";

/** crypto-store 的往返、错口令、篡改与改密码测试。生产参数只跑一次。 */

const assert = require("node:assert");
const {
  createVault,
  unlockVault,
  saveVault,
  changePassword,
  inspectVault,
} = require("./crypto-store.cjs");

const FAST = { N: 16384, r: 8, p: 1 };
const PASSWORD = "correct-horse-battery";
const ENTRIES = [
  {
    id: "1",
    type: "password",
    title: "GitHub",
    username: "a@example.com",
    password: "p@ssw0rd",
    group: "dev",
    tags: [],
    note: "",
    access: "panel-only",
    createdAt: 1,
    updatedAt: 1,
    usedAt: 0,
  },
  {
    id: "2",
    type: "totp",
    title: "Cloudflare",
    secret: "JBSWY3DPEHPK3PXP",
    digits: 6,
    period: 30,
    algorithm: "sha1",
    issuer: "Cloudflare",
    account: "b@example.com",
    group: "dev",
    tags: [],
    note: "",
    access: "always",
    createdAt: 1,
    updatedAt: 1,
    usedAt: 0,
  },
];

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log("PASS " + name);
}

function build(entries = ENTRIES, password = PASSWORD) {
  return createVault(password, entries, { scrypt: FAST, now: 1700000000000 });
}

ok("建库与解锁往返", () => {
  const { file, dek } = build();
  assert.strictEqual(file.magic, "CYRENE-KEYRING");
  assert.strictEqual(file.entryCount, 2);
  assert.ok(!JSON.stringify(file).includes("p@ssw0rd"), "库文件里出现了明文密码");
  assert.ok(!JSON.stringify(file).includes("JBSWY3DPEHPK3PXP"), "库文件里出现了明文 secret");

  const opened = unlockVault(file, PASSWORD);
  assert.strictEqual(opened.entries.length, 2);
  assert.strictEqual(opened.entries[0].password, "p@ssw0rd");
  assert.strictEqual(opened.entries[1].secret, "JBSWY3DPEHPK3PXP");
  assert.ok(opened.dek.equals(dek), "解锁得到的 DEK 应与建库时一致");
});

ok("空库也能建", () => {
  const { file } = build([]);
  assert.strictEqual(file.entryCount, 0);
  const opened = unlockVault(file, PASSWORD);
  assert.deepStrictEqual(opened.entries, []);
});

ok("错口令被拒绝", () => {
  const { file } = build();
  assert.throws(() => unlockVault(file, "wrong-password"), /主密码不对/);
});

ok("短密码被拒绝", () => {
  assert.throws(() => createVault("123", []), /至少 12 位/);
});

ok("篡改条目密文被拒绝", () => {
  const { file } = build();
  const bytes = Buffer.from(file.vault.data, "base64");
  bytes[0] ^= 1;
  const tampered = { ...file, vault: { ...file.vault, data: bytes.toString("base64") } };
  assert.throws(() => unlockVault(tampered, PASSWORD), /校验失败/);
});

ok("篡改条目计数被拒绝", () => {
  const { file } = build();
  assert.throws(() => unlockVault({ ...file, entryCount: 3 }, PASSWORD), /校验失败/);
});

ok("篡改 KDF 盐被拒绝", () => {
  const { file } = build();
  const salt = Buffer.from(file.kdf.salt, "base64");
  salt[0] ^= 1;
  const tampered = {
    ...file,
    kdf: { ...file.kdf, salt: salt.toString("base64") },
  };
  assert.throws(() => unlockVault(tampered, PASSWORD), /主密码不对|被改过/);
});

ok("篡改包裹密钥被拒绝", () => {
  const { file } = build();
  const bytes = Buffer.from(file.wrappedKey.data, "base64");
  bytes[0] ^= 1;
  const tampered = { ...file, wrappedKey: { ...file.wrappedKey, data: bytes.toString("base64") } };
  assert.throws(() => unlockVault(tampered, PASSWORD), /主密码不对|被改过/);
});

ok("非库文件被拒绝", () => {
  assert.throws(() => unlockVault("{}", PASSWORD), /不是钥匙环的库文件/);
  assert.throws(() => unlockVault("not json", PASSWORD), /不是合法 JSON/);
});

ok("保存后条目更新且 DEK 不变", () => {
  const { file, dek } = build();
  const next = [{ ...ENTRIES[0], title: "GitHub 主账号" }];
  const saved = saveVault(file, dek, next, { now: 1700000001000 });
  assert.strictEqual(saved.entryCount, 1);
  assert.strictEqual(saved.updatedAt, 1700000001000);
  assert.strictEqual(saved.kdf.salt, file.kdf.salt, "保存不应更换盐");

  const opened = unlockVault(saved, PASSWORD);
  assert.strictEqual(opened.entries.length, 1);
  assert.strictEqual(opened.entries[0].title, "GitHub 主账号");
});

ok("改主密码时短密码被拒绝", () => {
  const { file, dek } = build();
  assert.throws(() => changePassword(file, dek, "12345678", { scrypt: FAST }), /至少 12 位/);
  assert.throws(() => changePassword(file, dek, "12345678901", { scrypt: FAST }), /至少 12 位/);
});

ok("改主密码后新密码可解，旧密码失效", () => {
  const { file, dek } = build();
  const rotated = changePassword(file, dek, "new-password-2026", { scrypt: FAST });
  assert.notStrictEqual(rotated.kdf.salt, file.kdf.salt, "改密码应更换盐");

  const opened = unlockVault(rotated, "new-password-2026");
  assert.strictEqual(opened.entries.length, 2);

  assert.throws(() => unlockVault(rotated, PASSWORD), /主密码不对/);
  assert.ok(opened.dek.equals(dek), "改密码不应更换 DEK");
});

ok("inspectVault 只看外壳", () => {
  const { file } = build();
  const info = inspectVault(file);
  assert.strictEqual(info.ok, true);
  assert.strictEqual(info.entryCount, 2);
  assert.strictEqual(inspectVault("{}").ok, false);
});

ok("生产参数可建可解", () => {
  const { file } = createVault(PASSWORD, ENTRIES, { now: 1700000000000 });
  assert.strictEqual(file.kdf.N, 131072);
  const opened = unlockVault(file, PASSWORD);
  assert.strictEqual(opened.entries.length, 2);
});

console.log("\nPASS " + passed + " checks");
