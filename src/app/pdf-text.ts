// Extraer los textos con posición de un PDF (docs/PLAN-R4.md §2). La lectura del resumen es pura y
// vive en `domain/galicia-visa.ts`.
import type * as Pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { StatementFormatError, parseGaliciaVisa } from '../domain';
import type { GaliciaStatement, PdfTextItem } from '../domain';

export type PdfjsModule = typeof Pdfjs;

/** Se mira con `file.size`, antes de leer el archivo. */
export const MAX_PDF_BYTES = 10 * 1024 * 1024;
export const MAX_PDF_PAGES = 20;
export const MAX_PDF_ITEMS = 20_000;

/** Lo único que se usa del archivo elegido. */
export type PdfSource = Pick<Blob, 'size' | 'arrayBuffer'>;

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

/** Un PDF se reconoce por sus primeros bytes, no por el nombre (decisión 13). */
export function isPdfBytes(bytes: Uint8Array): boolean {
  return PDF_MAGIC.every((byte, index) => bytes[index] === byte);
}

/** Mira los primeros bytes del archivo. */
export async function looksLikePdf(file: Pick<Blob, 'slice'>): Promise<boolean> {
  return isPdfBytes(new Uint8Array(await file.slice(0, PDF_MAGIC.length).arrayBuffer()));
}

function errorName(error: unknown): string {
  return typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : '';
}

/**
 * Los textos de todas las páginas, con un `pdfjs` ya cargado. Sin fuentes y sin pedidos de red (pdf.js
 * 6.5 ya no usa eval): no se pasan `cMapUrl`, `standardFontDataUrl` ni `wasmUrl`. El worker se termina
 * siempre, y también si `signal` se aborta (por ejemplo, al bloquearse la app).
 */
export async function extractWith(pdfjs: PdfjsModule, data: Uint8Array, signal?: AbortSignal): Promise<PdfTextItem[]> {
  const task = pdfjs.getDocument({
    data,
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    stopAtErrors: true,
    useWorkerFetch: false,
  });
  const abort = (): void => {
    void task.destroy();
  };
  signal?.addEventListener('abort', abort);
  try {
    let doc;
    try {
      doc = await task.promise;
    } catch (error) {
      const name = errorName(error);
      if (name === 'PasswordException') throw new StatementFormatError('pdf-password');
      if (name === 'InvalidPDFException') throw new StatementFormatError('not-pdf');
      throw error;
    }
    if (doc.numPages > MAX_PDF_PAGES) throw new StatementFormatError('too-large');
    const items: PdfTextItem[] = [];
    for (let page = 1; page <= doc.numPages; page++) {
      if (signal?.aborted === true) throw new DOMException('Lectura cancelada.', 'AbortError');
      const content = await (await doc.getPage(page)).getTextContent();
      for (const item of content.items) {
        if (!('str' in item) || item.str.trim() === '') continue;
        const transform = item.transform as number[];
        items.push({
          page,
          x: transform[4] ?? 0,
          y: transform[5] ?? 0,
          width: item.width,
          height: item.height > 0 ? item.height : Math.abs(transform[3] ?? 0),
          str: item.str,
        });
        if (items.length > MAX_PDF_ITEMS) throw new StatementFormatError('too-large');
      }
    }
    return items;
  } finally {
    signal?.removeEventListener('abort', abort);
    await task.destroy();
  }
}

/** Lee el PDF elegido: el tamaño, los primeros bytes y después pdf.js, cargado recién ahora. */
export async function extractPdfText(source: PdfSource, signal?: AbortSignal): Promise<PdfTextItem[]> {
  if (source.size > MAX_PDF_BYTES) throw new StatementFormatError('too-large');
  const bytes = new Uint8Array(await source.arrayBuffer());
  if (!isPdfBytes(bytes)) throw new StatementFormatError('not-pdf');
  const { pdfjs } = await import('./pdfjs-loader');
  return extractWith(pdfjs, bytes, signal);
}

/** Lee el resumen de la Visa de Galicia entero o lo rechaza entero (`StatementFormatError`). */
export async function readCardStatement(source: PdfSource, signal?: AbortSignal): Promise<GaliciaStatement> {
  return parseGaliciaVisa(await extractPdfText(source, signal));
}
