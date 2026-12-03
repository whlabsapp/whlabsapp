// Turns a Word file into a PDF with LibreOffice, which is installed in the app's
// container. One conversion at a time: LibreOffice does not like company.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

let queue = Promise.resolve();

async function convert(docx) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'whl-pdf-'));
  try {
    await fs.writeFile(path.join(dir, 'report.docx'), docx);
    await new Promise((resolve, reject) => {
      execFile('soffice', [`-env:UserInstallation=file://${dir}/profile`, '--headless', '--norestore', '--convert-to', 'pdf', '--outdir', dir, path.join(dir, 'report.docx')],
        { timeout: 90000, env: { ...process.env, HOME: dir } }, (err) => (err ? reject(err) : resolve()));
    });
    const pdf = await fs.readFile(path.join(dir, 'report.pdf'));
    if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('not a PDF');
    return pdf;
  } catch (err) {
    throw new Error(err.code === 'ENOENT' ? 'The PDF converter is not installed on this server.' : 'The report could not be turned into a PDF. Try again in a moment.', { cause: err });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export function docxToPdf(config, docx) {
  if (config.pdf?.convert) return config.pdf.convert(docx); // tests
  const run = queue.then(() => convert(docx));
  queue = run.catch(() => {});
  return run;
}
