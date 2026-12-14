// Leer el reporte elegido (docs/PLAN-F9.md §2). La conciliación es pura y vive en `domain/reconcile.ts`.
import { ImportFormatError, MAX_MP_REPORT_BYTES, parseMpReport } from '../domain';
import type { MpReport } from '../domain';

/** Lo único que se usa del archivo elegido: el tamaño se mira antes de leerlo. */
export type ReportSource = Pick<Blob, 'size' | 'text'>;

/**
 * Lee el reporte entero o lo rechaza entero. Se lee con `text()`, nunca con `fetch` de una URL
 * `blob:` (la CSP lo bloquearía). No escribe nada: importar recién guarda con `importBatch`.
 */
export async function readMpReport(source: ReportSource): Promise<MpReport> {
  if (source.size > MAX_MP_REPORT_BYTES) throw new ImportFormatError('too-large');
  return parseMpReport(await source.text());
}
