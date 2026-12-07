(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.StepDebitPdfBundle = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  async function merge(groups, pdfLib = globalThis.PDFLib) {
    if (!pdfLib?.PDFDocument || !Array.isArray(groups) || !groups.length) throw new Error("PDF結合の入力を確認してください。");
    const familyPdfs = [];
    for (const files of groups) {
      if (!Array.isArray(files) || !files.length) throw new Error("世帯PDFの元ファイルがありません。");
      const family = await pdfLib.PDFDocument.create();
      for (const bytes of files) {
        const source = await pdfLib.PDFDocument.load(bytes);
        const pages = await family.copyPages(source, source.getPageIndices());
        pages.forEach(page => family.addPage(page));
      }
      familyPdfs.push(await family.save({ useObjectStreams: false }));
    }
    const combined = await pdfLib.PDFDocument.create();
    for (const bytes of familyPdfs) {
      const family = await pdfLib.PDFDocument.load(bytes);
      const pages = await combined.copyPages(family, family.getPageIndices());
      pages.forEach(page => combined.addPage(page));
    }
    return { familyPdfs, combinedBytes: await combined.save({ useObjectStreams: false }), totalPages: combined.getPageCount() };
  }
  return { merge };
});
