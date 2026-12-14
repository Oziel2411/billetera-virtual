import { describe, expect, it } from 'vitest';
import { ImportFormatError, MAX_MP_REPORT_BYTES } from '../domain';
import { SAMPLE_REPORT } from '../domain/mp-report.fixture';
import { readMpReport } from './import';

describe('readMpReport', () => {
  it('un archivo de más de 5 MiB se rechaza sin leerlo', async () => {
    let read = false;
    const source = {
      size: MAX_MP_REPORT_BYTES + 1,
      text: () => {
        read = true;
        return Promise.resolve('');
      },
    };
    const error = await readMpReport(source).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ImportFormatError);
    expect(error instanceof ImportFormatError ? error.reason : null).toBe('too-large');
    expect(read).toBe(false);
  });

  it('justo 5 MiB todavía se lee', async () => {
    const report = await readMpReport({ size: MAX_MP_REPORT_BYTES, text: () => Promise.resolve(SAMPLE_REPORT) });
    expect(report.rows).toHaveLength(7);
  });
});
