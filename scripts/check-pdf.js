// Run while the container image is built: fills every report template and turns
// it into a PDF, so a broken converter or template stops the build.
import { docxToPdf } from '../src/pdf.js';
import { buildReport, REPORT_TEMPLATES } from '../src/reports.js';

const job = { lab_number: 'CHECK', report_number: '0', letter: 'A' };
for (const id of Object.keys(REPORT_TEMPLATES)) {
  const { buffer } = buildReport(id, job, { values: { company: 'Build check' }, rows: [{ type: 'Side Bend', result: 'Acceptable' }] });
  const pdf = await docxToPdf({}, buffer);
  console.log(`${id}: PDF of ${pdf.length} bytes`);
}
