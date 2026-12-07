const assert = require("node:assert/strict");
const { parseText, parseZenginBytes } = require("../assets/ricoh-result.js");

const csv = parseText("顧客番号,振替結果コード,引落金額\n1164,1,40984\n1176,0,15800\n");
assert.equal(csv.totalCount, 2);
assert.deepEqual(csv.failures.map(row => [row.studentCode, row.reason, row.amount]), [["1164", "資金不足", 40984]]);

const ricoh = parseText("顧客番号,顧客名カナ,引落年月日,引落金融機関コード,預金種類コード,口座番号,預金者名カナ,引落金額,振替結果コード\n1164,TEST,20261127,00050297,1,1741008,TEST,25185,1\n1176,TEST,20261127,00050297,1,1741008,TEST,15800,1\n");
assert.equal(ricoh.totalCount, 2);
assert.equal(ricoh.debitDate, "2026-11-27");
assert.equal(ricoh.subjectMonth, "2026-12");
assert.deepEqual(ricoh.failures.map(row => [row.studentCode, row.amount, row.resultCode]), [["1164", 25185, "1"], ["1176", 15800, "1"]]);

const detail = Buffer.alloc(120, 0x20);
detail[0] = 0x32;
Buffer.from("0000040984", "ascii").copy(detail, 46);
Buffer.from("1164", "ascii").copy(detail, 57);
detail[77] = 0x31;
const header = Buffer.alloc(120, 0x20); header[0] = 0x31;
const trailer = Buffer.alloc(120, 0x20); trailer[0] = 0x38;
const end = Buffer.alloc(120, 0x20); end[0] = 0x39;
const zengin = parseZenginBytes(Buffer.concat([header, Buffer.from("\r\n"), detail, Buffer.from("\r\n"), trailer, Buffer.from("\r\n"), end]));
assert.equal(zengin.format, "全銀協規定形式（120バイト）");
assert.deepEqual(zengin.failures.map(row => [row.studentCode, row.resultCode, row.amount]), [["1164", "1", 40984]]);

assert.throws(() => parseText("not,a,recognized,file\n"), /TXT\/CSV|列を特定できません/);
console.log("debit-result: ok");
