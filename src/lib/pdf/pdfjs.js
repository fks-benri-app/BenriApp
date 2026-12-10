// pdf.js を読み込む(開くときだけ)。OCR の PDF 読みと、予定表の PDF 表示で同じものを使う。
let pdfjsPromise = null;

function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const [pdfjs, { default: workerSrc }] = await Promise.all([
        import('pdfjs-dist/build/pdf.mjs'),
        import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
      ]);
      pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
      return pdfjs;
    })().catch((e) => {
      pdfjsPromise = null; // 失敗したときは、次にやり直せるようにする
      throw e;
    });
  }
  return pdfjsPromise;
}

export { loadPdfjs };
