// Un PDF INVENTADO, armado en memoria a partir de textos con posición (docs/PLAN-R4.md §8). Solo para
// tests y pruebas en el navegador: Helvetica sin incrustar, sin compresión. Ningún PDF real.
import type { PdfTextItem } from '../domain';

/** Largo en bytes de un texto Latin-1 (todos los caracteres del fixture están en WinAnsi). */
function latin1Length(text: string): number {
  return text.length;
}

function latin1Bytes(text: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code > 0xff) throw new Error('El fixture tiene un carácter fuera de Latin-1.');
    bytes[index] = code;
  }
  return bytes;
}

/** Texto literal de PDF en Latin-1 (WinAnsi): escapa `\`, `(` y `)`. */
function pdfString(text: string): string {
  return text.replace(/[\\()]/g, (char) => `\\${char}`);
}

/** Un PDF mínimo, con Helvetica sin incrustar y cada texto en su posición. Sin contraseña salvo `encrypt`. */
export function makePdf(items: readonly PdfTextItem[], options: { encrypt?: boolean } = {}): Uint8Array<ArrayBuffer> {
  const pages = [...new Set(items.map((item) => item.page))].sort((a, b) => a - b);
  const objects: string[] = [];
  const add = (body: string): number => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add('');
  const pagesObj = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const pageIds: number[] = [];
  for (const page of pages) {
    const ops = items
      .filter((item) => item.page === page)
      .map((item) => `BT /F1 8 Tf ${item.x.toFixed(2)} ${item.y.toFixed(2)} Td (${pdfString(item.str)}) Tj ET`)
      .join('\n');
    const content = add(`<< /Length ${String(latin1Length(ops))} >>\nstream\n${ops}\nendstream`);
    pageIds.push(
      add(
        `<< /Type /Page /Parent ${String(pagesObj)} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${String(font)} 0 R >> >> /Contents ${String(content)} 0 R >>`,
      ),
    );
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${String(pagesObj)} 0 R >>`;
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${String(id)} 0 R`).join(' ')}] /Count ${String(pageIds.length)} >>`;
  let encryptRef = '';
  if (options.encrypt === true) {
    const encrypt = add(
      '<< /Filter /Standard /V 1 /R 2 /O <0000000000000000000000000000000000000000000000000000000000000000> /U <0000000000000000000000000000000000000000000000000000000000000000> /P -4 >>',
    );
    encryptRef = ` /Encrypt ${String(encrypt)} 0 R /ID [<00000000000000000000000000000000> <00000000000000000000000000000000>]`;
  }
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(latin1Length(out));
    out += `${String(index + 1)} 0 obj\n${body}\nendobj\n`;
  });
  const xref = latin1Length(out);
  out += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  out += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${String(objects.length + 1)} /Root ${String(catalog)} 0 R${encryptRef} >>\nstartxref\n${String(xref)}\n%%EOF`;
  return latin1Bytes(out);
}

