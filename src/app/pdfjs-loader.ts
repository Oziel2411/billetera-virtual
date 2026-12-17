// pdf.js con su worker (docs/PLAN-R4.md §2). Este módulo se carga solo con `import()`, al abrir un PDF:
// el chunk y el worker quedan fuera del código principal. La versión legacy trae los polyfills que
// un Safari viejo no tiene. El worker es un archivo de la propia app (CSP: `script-src 'self'`).
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export { pdfjs };
