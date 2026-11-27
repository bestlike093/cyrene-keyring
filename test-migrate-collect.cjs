"use strict";

/**
 * 纯 Node 环境下验证迁移的读取链路。
 * 只打印统计和错误文本，不打印任何明文。
 */

const { collectLegacy } = require("./migrate.cjs");

collectLegacy()
  .then((result) => {
    console.log("构造出的条目数：" + result.entries.length);
    for (const item of result.entries) {
      console.log(
        "  - " +
          item.type.padEnd(8) +
          " " +
          String(item.title || "").slice(0, 24) +
          " secretLength=" +
          String(item.password || item.key || item.secret || "").length
      );
    }
    console.log("\n来源报告：");
    for (const row of result.report) {
      console.log(
        "  " +
          row.id.padEnd(14) +
          " found=" +
          row.found +
          " imported=" +
          row.imported +
          " failed=" +
          row.failed +
          (row.errors && row.errors.length ? " | " + row.errors.join(" / ").slice(0, 120) : "")
      );
    }
  })
  .catch((error) => {
    console.error("失败：" + error.message);
    process.exitCode = 1;
  });
