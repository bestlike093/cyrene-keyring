"use strict";

/**
 * guard.cjs 的纯逻辑测试。没有 Electron、没有磁盘，只验证时间和计数。
 * 跑：node test-guard.cjs
 */

const assert = require("node:assert");
const guard = require("./guard.cjs");

const H = 60 * 60 * 1000;
const D = 24 * H;
const T0 = 1_700_000_000_000;

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log("ok " + passed + " - " + name);
}

/** 让 lastSeen 平滑走到 target，每步 1 分钟。模拟「程序一直开着」。 */
function walk(g, from, to) {
  let t = from;
  while (t < to) {
    t = Math.min(t + 60 * 1000, to);
    g = guard.status(g, t).guard;
  }
  return { guard: g, now: t };
}

/** 模拟「在 t 时刻刚刚调用过一次」，下一次观察不算跳变。 */
function touched(g, t) {
  return { ...g, lastSeen: t };
}

check("初始状态：第 0 档，5 次全在", () => {
  const g = guard.normalize(null, T0);
  const s = guard.status(g, T0);
  assert.strictEqual(s.stage, 0);
  assert.strictEqual(s.remaining, 5);
  assert.strictEqual(s.locked, false);
  assert.strictEqual(s.unlockMode, "hello");
});

check("5 次用完就锁，等到 1 小时后进下一档", () => {
  let g = guard.normalize(null, T0);
  let t = T0;
  for (let i = 0; i < 4; i += 1) {
    const r = guard.beginAttempt(g, t);
    assert.strictEqual(r.ok, true);
    g = r.guard;
  }
  assert.strictEqual(guard.status(g, t).remaining, 1);

  const fifth = guard.beginAttempt(g, t);
  assert.strictEqual(fifth.ok, true);
  g = fifth.guard;
  assert.strictEqual(guard.status(g, t).locked, true);

  const blocked = guard.beginAttempt(g, t);
  assert.strictEqual(blocked.ok, false, "第六次必须被挡");

  t = T0 + H;
  const next = guard.status(touched(g, t), t);
  assert.strictEqual(next.stage, 1);
  assert.strictEqual(next.remaining, 5);
  assert.strictEqual(next.locked, false);
  assert.strictEqual(next.stageLabel, "1 天");
});

check("没用完的窗口过完，原档重开不升档", () => {
  let g = guard.normalize(null, T0);
  let t = T0;
  for (let i = 0; i < 2; i += 1) g = guard.beginAttempt(g, t).guard;
  assert.strictEqual(guard.status(g, t).remaining, 3);

  const after = guard.status(touched(g, T0 + H), T0 + H);
  assert.strictEqual(after.stage, 0, "只用了 2 次，不该升档");
  assert.strictEqual(after.remaining, 5);
});

check("阶梯一路推到 8 年档，每档 5 次", () => {
  let g = guard.normalize(null, T0);
  let t = T0;
  for (let stage = 0; stage < guard.STAGES.length; stage += 1) {
    for (let i = 0; i < 5; i += 1) {
      const r = guard.beginAttempt(g, t);
      assert.strictEqual(r.ok, true, "第 " + stage + " 档第 " + i + " 次应允许");
      g = r.guard;
    }
    const locked = guard.status(g, t);
    assert.strictEqual(locked.locked, true, "第 " + stage + " 档应锁定");
    assert.strictEqual(locked.retryAt, t + guard.STAGES[stage].ms, "要等满这一档的窗口");

    t = locked.retryAt;
    g = guard.status(touched(g, t), t).guard;
    assert.strictEqual(g.used, 0);
    if (stage < guard.STAGES.length - 1) {
      assert.strictEqual(g.stage, stage + 1, "应进下一档");
    } else {
      assert.strictEqual(g.stage, guard.STAGES.length - 1, "最高档保持不变");
    }
  }
  assert.strictEqual(guard.status(g, t).stageLabel, "8 年");
});

check("系统时间往回拨，直接耗完当前窗口", () => {
  let g = guard.normalize(null, T0);
  g = guard.beginAttempt(g, T0).guard;
  const seen = T0 + 10 * D;

  g = walk(g, T0, seen).guard;
  g = guard.beginAttempt(g, seen).guard;

  const s = guard.status(g, seen);
  assert.strictEqual(s.tamper, 0, "平滑走过 10 天不该记成跳变");

  const back = guard.status(g, T0);
  assert.strictEqual(back.tamper, 1, "应记一次时间回拨");
  assert.strictEqual(back.locked, true, "回拨后当前窗口应被耗完");
  assert.ok(back.retryAt > T0, "冷却锚点不能被拨回去");
});

check("回拨后的锚点固定在见过的最晚时间", () => {
  let g = guard.normalize(null, T0);
  g = guard.beginAttempt(g, T0).guard;
  const seen = T0 + 5 * H;

  g = walk(g, T0, seen).guard;
  g = guard.beginAttempt(g, seen).guard;

  const back = guard.status(g, T0);
  assert.strictEqual(back.guard.windowStart, seen);
  assert.strictEqual(back.retryAt, seen + guard.STAGES[0].ms);
});

check("时间往前拨，不发放新配额", () => {
  let g = guard.normalize(null, T0);
  for (let i = 0; i < 5; i += 1) g = guard.beginAttempt(g, T0).guard;
  assert.strictEqual(guard.status(g, T0).locked, true);

  // 把时钟直接拨过整个窗口，再打开面板
  const jumped = guard.status(g, T0 + 2 * H);
  assert.strictEqual(jumped.tamper, 1, "前跳要记一笔");
  assert.strictEqual(jumped.jumpDir, "forward");
  assert.strictEqual(jumped.locked, true, "前跳不能凭空解锁");
  assert.strictEqual(jumped.remaining, 0);
  assert.strictEqual(jumped.retryAt, T0 + 2 * H + H, "锁到跳变之后的那个窗口末");
  assert.strictEqual(jumped.stage, 0, "前跳本身不升档");
  assert.strictEqual(guard.beginAttempt(jumped.guard, T0 + 2 * H).ok, false);
});

check("前跳后把时间拨回，锚点仍在跳变那一刻", () => {
  let g = guard.normalize(null, T0);
  for (let i = 0; i < 5; i += 1) g = guard.beginAttempt(g, T0).guard;
  const jumped = guard.status(g, T0 + 2 * H);
  const back = guard.status(jumped.guard, T0 + 30 * 60 * 1000);

  assert.strictEqual(back.tamper, 2, "回拨再记一笔");
  assert.strictEqual(back.locked, true, "拨回去也解不开");
  assert.strictEqual(back.retryAt, T0 + 2 * H + H, "锚点不能被拨回去");
});

check("没被锁时前跳按正常流逝处理", () => {
  const g = guard.normalize(null, T0);
  const s = guard.status(g, T0 + 10 * H);

  assert.strictEqual(s.tamper, 0, "一次没用过，前跳没有收益，不算可疑");
  assert.strictEqual(s.locked, false);
  assert.strictEqual(s.remaining, 5);
  assert.strictEqual(s.guard.windowStart, T0 + 10 * H);
});

check("日期被拨到几十年后，回拨时拉回并升一档", () => {
  let g = guard.normalize(null, T0);
  for (let i = 0; i < 5; i += 1) g = guard.beginAttempt(g, T0).guard;

  const far = T0 + 40 * 365 * D;
  g = guard.status(g, far).guard;
  assert.strictEqual(g.windowStart, far, "前跳的锚点落在跳变那一刻");

  const back = guard.status(g, T0);
  assert.strictEqual(back.tamper, 2);
  assert.strictEqual(back.guard.windowStart, T0, "锚点拉回真实时间");
  assert.strictEqual(back.stage, 1, "跳太远升一档");
  assert.strictEqual(back.locked, true);
});

check("Hello 连续 3 次失败折算 1 次主密码尝试", () => {
  let g = guard.normalize(null, T0);
  let s = guard.recordHelloFailure(g, T0);
  assert.strictEqual(s.folded, false);
  assert.strictEqual(s.remaining, 5);
  g = s.guard;

  s = guard.recordHelloFailure(g, T0);
  assert.strictEqual(s.folded, false);
  assert.strictEqual(s.remaining, 5);
  g = s.guard;

  s = guard.recordHelloFailure(g, T0);
  assert.strictEqual(s.folded, true);
  assert.strictEqual(s.remaining, 4, "第 3 次 Hello 失败应折算掉一次主密码配额");
  assert.strictEqual(s.helloFails, 0, "折算后连击清零");
});

check("Hello 折算也能把配额用光", () => {
  let g = guard.normalize(null, T0);
  // 5 轮 × 3 次 = 15 次 Hello 失败
  for (let round = 0; round < 5; round += 1) {
    for (let i = 0; i < 3; i += 1) {
      const s = guard.recordHelloFailure(g, T0);
      g = s.guard;
    }
  }
  const s = guard.status(g, T0);
  assert.strictEqual(s.used, 5);
  assert.strictEqual(s.locked, true);
});

check("成功一次全部归零", () => {
  let g = guard.normalize(null, T0);
  for (let i = 0; i < 4; i += 1) g = guard.beginAttempt(g, T0).guard;
  g = guard.recordHelloFailure(g, T0).guard;
  g = guard.recordHelloFailure(g, T0).guard;

  const s = guard.recordSuccess(g, T0 + 1000);
  assert.strictEqual(s.stage, 0);
  assert.strictEqual(s.used, 0);
  assert.strictEqual(s.remaining, 5);
  assert.strictEqual(s.helloFails, 0);
});

check("等待文案能把毫秒说成人话", () => {
  assert.match(guard.describeWait(H), /小时/);
  assert.match(guard.describeWait(2 * D), /天/);
  assert.match(guard.describeWait(70 * D), /个月/);
  assert.match(guard.describeWait(3 * 365 * D), /年/);
});

console.log("\n全部通过：" + passed + " 项");
