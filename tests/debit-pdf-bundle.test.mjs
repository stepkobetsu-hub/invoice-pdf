import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { PDFDocument } from "pdf-lib";

const require = createRequire(import.meta.url);
const { merge } = require("../debit-failure/pdf-bundle.js");
const makePdf = async size => {
  const doc = await PDFDocument.create();
  doc.addPage(size);
  return doc.save();
};
const notice = await makePdf([595, 842]);
const invoice = await makePdf([400, 600]);
const { familyPdfs, combinedBytes, totalPages } = await merge([[notice, invoice, invoice], [notice, invoice], [notice, invoice]], { PDFDocument });
assert.equal(familyPdfs.length, 3);
assert.deepEqual(await Promise.all(familyPdfs.map(async bytes => (await PDFDocument.load(bytes)).getPageCount())), [3, 2, 2]);
const combined = await PDFDocument.load(combinedBytes);
assert.equal(totalPages, 7);
assert.equal(combined.getPageCount(), 7);
assert.deepEqual(combined.getPages().map(page => Math.round(page.getWidth())), [595, 400, 400, 595, 400, 595, 400]);
console.log("debit PDF bundle integration checks passed.");
