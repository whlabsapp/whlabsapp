// The tests that can be requested on a job, taken from the lab's intake form.
// `department` is the default owner of that kind of test, the same split the lab's
// spreadsheet script uses (heat treat, tensile, CVN and bends go to Mechanical;
// hardness, metallography and other testing to Metallurgical). It can be changed per job.

export const JOB_DEPARTMENTS = ['NDE', 'Metallurgical', 'Mechanical', 'Chemical', 'Welding'];
export const DEPARTMENT_STATUSES = ['TO-DO', 'IN PROGRESS', 'COMPLETE', 'ADDITIONAL TEST', 'N/A'];
// Statuses that mean the department still has work to do.
export const OPEN_STATUSES = ['TO-DO', 'IN PROGRESS', 'ADDITIONAL TEST'];

export const TEST_CATALOG = [
  { category: 'NDE', department: 'NDE', tests: ['LP', 'MP', 'UT', 'RT', 'VT'], stages: ['', 'Before PWHT', 'After PWHT'], hint: '' },
  { category: 'Heat treat', department: 'Mechanical', tests: ['Heat treat'], stages: [''], hint: 'Heat rate, hold temp, hold time, cool rate, quench type' },
  { category: 'Chemistry', department: 'Chemical', tests: ['Base metal', 'Weld metal'], stages: [''], hint: 'Elements requested' },
  { category: 'Tensile', department: 'Mechanical', tests: ['RST', '.505', '.350', '.250', 'Other'], stages: [''], hint: 'Longitudinal or transverse' },
  { category: 'CVN impacts', department: 'Mechanical', tests: ['CVN'], stages: [''], hint: 'Sets, number in set, location, temp, size, orientation' },
  { category: 'Bends', department: 'Mechanical', tests: ['Root', 'Face', 'Side'], stages: [''], hint: 'Longitudinal or transverse' },
  { category: 'Hardness', department: 'Metallurgical', tests: ['HR', 'HV', 'HK', 'HB'], stages: [''], hint: 'Location, number of readings' },
  { category: 'Metallography', department: 'Metallurgical', tests: ['Macro', 'Micro', 'Photo mag', 'Grain size', 'Etch test'], stages: [''], hint: '' },
  { category: 'Other', department: 'Metallurgical', tests: ['Calibration', 'Corrosion', 'Ferrite', 'Magnetic permeability', 'Field gradient', 'Other'], stages: [''], hint: '' },
];
