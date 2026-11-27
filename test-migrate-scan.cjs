"use strict";

const { scanLegacy } = require("./migrate.cjs");

const result = scanLegacy();
for (const source of result.sources) {
  console.log(
    source.id.padEnd(16) +
      " available=" +
      source.available +
      " count=" +
      source.count
  );
}
console.log("\n合计可迁移条目：" + result.sources.reduce((sum, item) => sum + item.count, 0));
