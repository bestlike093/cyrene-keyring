"use strict";

/**
 * 只编译 panel.html 里的内联脚本，确认没有语法错误。
 * 不执行，所以 require("electron") 不会被真的调用。
 */

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "panel.html"), "utf8");
const blocks = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
  (match) => match[1],
);

if (!blocks.length) throw new Error("panel.html 里没有找到内联 script");

const code = blocks.join("\n;\n");
new vm.Script(code, { filename: "panel-inline.js" });

// 三页结构与导航
["entriesPage", "settingsPage", "aboutPage"].forEach((id) => {
  if (!html.includes('id="' + id + '"')) throw new Error("缺少页面容器：" + id);
});
if (!html.includes('id="mainTabs"')) throw new Error("缺少主导航");
if (!html.includes('id="fTotpSource"')) throw new Error("缺少添加弹窗里的 2FA 导入入口");
if (html.includes('id="importTabs"')) throw new Error("2FA 导入不应再是独立页签");

const headerStart = html.indexOf('<header class="bar">');
const headerEnd = html.indexOf("</header>", headerStart);
const lockAt = html.indexOf('id="lockBtn"');
if (lockAt < headerStart || lockAt > headerEnd) throw new Error("锁定按钮应在顶栏内");

const toolbarStart = html.indexOf('class="toolbar"');
const toolbarEnd = html.indexOf("</div>", toolbarStart);
const addAt = html.indexOf('id="addBtn"');
if (addAt < toolbarStart || addAt > toolbarEnd) throw new Error("添加按钮应在条目工具栏内");

const totpStart = html.indexOf('id="fieldsTotp"');
const totpEnd = html.indexOf('id="fieldsApiKey"');
const totpSourceAt = html.indexOf('id="fTotpSource"');
if (totpSourceAt < totpStart || totpSourceAt > totpEnd) throw new Error("2FA 导入入口应在 TOTP 字段区");

if (html.includes("主密码（至少 8 位）") || html.includes("新主密码（至少 8 位）")) {
  throw new Error("主密码文案仍写 8 位");
}
const setupAt = html.indexOf('$("setupPass").value');
if (setupAt < 0 || !html.slice(setupAt, setupAt + 300).includes("p1.length < 12")) {
  throw new Error("建库前端校验未按 12 位");
}
const changeAt = html.indexOf('$("newPass").value');
if (changeAt < 0 || !html.slice(changeAt, changeAt + 300).includes("newPassword.length < 12")) {
  throw new Error("改主密码前端校验未按 12 位");
}

const navPages = [...html.matchAll(/data-page="(entries|settings|about)"/g)].map((m) => m[1]);
if (new Set(navPages).size !== 3) throw new Error("导航页签不完整：" + navPages.join(","));
if (!/function setMainPage\(/.test(code)) throw new Error("缺少 setMainPage");
if (/querySelectorAll\("\.tab"\)/.test(code)) throw new Error("页签选择器未限定容器，会和主导航冲突");

console.log("panel.html 内联脚本语法 OK：" + code.split(/\r?\n/).length + " 行");
console.log("三页结构 OK：条目 / 设置 / 说明");
