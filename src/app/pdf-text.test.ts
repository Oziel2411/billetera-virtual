// Integración con pdf.js en Node (docs/PLAN-R4.md decisión 14): un PDF INVENTADO, armado acá a partir
// del fixture del resumen, se lee con pdf.js y con el parser. Ningún PDF real.
import { beforeAll, describe, expect, it } from 'vitest';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { StatementFormatError, parseGaliciaVisa } from '../domain';
import { DEFAULT_CONSUMOS, statementItems } from '../domain/galicia-visa.fixture';
import { makePdf } from './pdf-fixture';
import { extractPdfText, extractWith, isPdfBytes, looksLikePdf } from './pdf-text';

beforeAll(() => {
  // En Node, pdf.js carga el worker en el mismo hilo, desde este archivo.
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs', import.meta.url).href;
});

describe('extractWith (pdf.js en Node)', () => {
  it('un PDF inventado da los textos en sus posiciones, y el parser lee lo mismo que con el fixture', async () => {
    const fixture = statementItems({ consumos: DEFAULT_CONSUMOS });
    const extracted = await extractWith(pdfjs, makePdf(fixture));
    const supermercado = extracted.find((item) => item.str.includes('SUPERMERCADO EJEMPLO'));
    expect(supermercado?.page).toBe(1);
    expect(supermercado?.x).toBeCloseTo(84, 0);
    expect(extracted.some((item) => item.str.includes('DÓLARES'))).toBe(true);

    const fromPdf = parseGaliciaVisa(extracted);
    const fromFixture = parseGaliciaVisa(fixture);
    expect(fromPdf.lines.map((line) => line.key)).toStrictEqual(fromFixture.lines.map((line) => line.key));
    expect(fromPdf.charges.map((charge) => [charge.chargeKind, charge.amountMinor])).toStrictEqual(
      fromFixture.charges.map((charge) => [charge.chargeKind, charge.amountMinor]),
    );
    expect(fromPdf.dates).toStrictEqual(fromFixture.dates);
    expect(fromPdf.total).toStrictEqual(fromFixture.total);
  });

  it('un PDF con contraseña → pdf-password', async () => {
    const error = await extractWith(pdfjs, makePdf([{ page: 1, x: 10, y: 10, width: 10, height: 8, str: 'X' }], { encrypt: true })).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(StatementFormatError);
    expect((error as StatementFormatError).reason).toBe('pdf-password');
  });

  it('bytes que no son un PDF → not-pdf, sin cargar pdf.js', async () => {
    const bytes = new TextEncoder().encode('SOURCE_ID;PAYMENT_METHOD_TYPE');
    expect(isPdfBytes(bytes)).toBe(false);
    expect(isPdfBytes(makePdf([]))).toBe(true);
    expect(await looksLikePdf(new Blob([bytes]))).toBe(false);
    expect(await looksLikePdf(new Blob([makePdf([])]))).toBe(true);
    const error = await extractPdfText(new Blob([bytes])).catch((e: unknown) => e);
    expect((error as StatementFormatError).reason).toBe('not-pdf');
  });

  it('un archivo de más de 10 MiB → too-large, sin leerlo', async () => {
    const error = await extractPdfText({
      size: 10 * 1024 * 1024 + 1,
      arrayBuffer: () => Promise.reject(new Error('no se tenía que leer')),
    }).catch((e: unknown) => e);
    expect((error as StatementFormatError).reason).toBe('too-large');
  });
});
