import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { parseHRWorkbook } from './hrWorkbook.js';

// The layout of "Final Engosoft Data-Base": a banner row above the headers,
// extra report sheets around the data sheet, and placeholder values (0,
// "In-Active", a sector name) in cells that have no real value.
const HEADERS = [
  'Emp ID', 'Name English', 'Name', 'Name Form', 'Sector', 'Department', 'Title', 'Direct Manager',
  'Direct Manager Name', 'Hiring Date', 'Employee Status', 'Resgnation Date', 'Work Type', 'Shift Start',
  'Shift end', 'Weekly hours ', 'Day off 1', 'Day off 2', 'Company Email address', 'Company Email address Form',
  'CIB Name', 'CIB Status', 'CIB Number', 'company phone number KSA Form', 'company phone number Egypt',
  'Personal Mail', 'Mobile Number ', 'National ID ', 'Gender', 'Birth Date', 'Address', 'Education',
  'Graduation Year', 'Religion', 'Military Status', 'ID', 'رقم تأميني', 'Document Collection', 'Document Rate',
];

async function databaseWorkbook(rows) {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Report Database 2026').addRow(['Engosoft Report 2026']);
  const sheet = workbook.addWorksheet('Engosoft Data-Base');
  sheet.addRow(HEADERS.map(() => 'Company Information'));
  sheet.addRow(HEADERS);
  for (const row of rows) sheet.addRow(HEADERS.map((header) => row[header] ?? null));
  // Weekly hours keep a date format in the real file, so 40 reads as 1900-02-08.
  sheet.getColumn(HEADERS.indexOf('Weekly hours ') + 1).numFmt = 'yyyy-mm-dd';
  workbook.addWorksheet('Door').addRows([['Emp ID', 'Name English', 'Department'], [1, 'Someone', 'HR']]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test('the full employee database imports every row with its sector and no placeholder values', async () => {
  const rows = Array.from({ length: 120 }, (_, index) => ({
    'Emp ID': 100 + index,
    'Name English': `Employee ${index}`,
    Name: `موظف ${index}`,
    Sector: index % 3 === 0 ? 'Sales Operation Sector' : index % 3 === 1 ? 'eLearning Sector' : 'Finance Sector',
    Department: 'Sales B2C Department',
    Title: 'Sales Specialist',
    'Employee Status': index % 4 === 0 ? 'In-Active' : 'Active',
    'Direct Manager': index % 4 === 0 ? 'In-Active' : 'CEO',
    'Direct Manager Name': index % 4 === 0 ? 'In-Active' : 'Eng-Taha',
    'Work Type': index % 2 ? 'Full time' : 'Full Time',
    'Weekly hours ': 40,
    'Day off 1': 'Friday',
    'Day off 2': index % 2 ? 'saturday' : 'Saturday WFH',
    'Company Email address': index === 1 ? 'Admin Sector' : index === 2 ? 0 : `user${index}@engosoft.com`,
    'Company Email address Form': index === 1 ? 'form1@engosoft.com' : null,
    'CIB Name': 0,
    'CIB Status': 0,
    'CIB Number': 0,
    'company phone number KSA Form': '000',
    'company phone number Egypt': 1050855795,
    'Personal Mail': 0,
    'Mobile Number ': 1155611281,
    'National ID ': 29612090103436,
    Gender: 'Male',
    'Birth Date': index === 3 ? 0 : new Date(Date.UTC(1996, 11, 9)),
    Address: 0,
    Education: 0,
    'Graduation Year': 0,
    Religion: 'muslim',
    'Military Status': 0,
    ID: 1,
    'رقم تأميني': index % 2,
    'Document Collection': 'In-Active',
    'Document Rate': 0.8,
  }));

  const parsed = await parseHRWorkbook(await databaseWorkbook(rows), 'master');
  const employees = parsed.payload.employees;
  assert.equal(parsed.source, 'master');
  assert.equal(employees.length, 120);
  assert.deepEqual(parsed.summary, { rows: 120, active: 90, inactive: 30, sectors: 3, withSector: 120 });
  assert.deepEqual([...new Set(employees.map((employee) => employee.sector))].sort(), ['Finance Sector', 'Sales Operation Sector', 'eLearning Sector']);

  const [first, second, third, fourth] = employees;
  assert.equal(first.directManager, '');
  assert.equal(second.directManager, 'Eng-Taha');
  assert.equal(second.directManagerTitle, 'CEO');
  assert.equal(second.companyEmail, 'form1@engosoft.com');
  assert.equal(third.companyEmail, '');
  assert.equal(fourth.companyEmail, 'user3@engosoft.com');
  assert.equal(fourth.birthDate, null);
  assert.equal(first.birthDate, '1996-12-09');
  assert.equal(first.weeklyHours, 40);
  assert.equal(first.workType, 'Full Time');
  assert.equal(second.workType, 'Full Time');
  assert.deepEqual(first.daysOff, ['Friday', 'Saturday WFH']);
  assert.deepEqual(second.daysOff, ['Friday', 'Saturday']);
  assert.equal(first.religion, 'Muslim');
  for (const key of ['bankName', 'bankStatus', 'bankAccount', 'companyPhoneKsa', 'personalEmail', 'address', 'education', 'militaryStatus', 'socialInsuranceNumber']) {
    assert.equal(first[key], '', key);
  }
  assert.equal(first.graduationYear, null);
  assert.equal(first.companyPhoneEgypt, '01050855795');
  assert.equal(first.mobile, '01155611281');
  assert.equal(first.documents.socialInsurance, false);
  assert.equal(second.documents.socialInsurance, true);
  assert.equal(first.documents.collectionStatus, '');
});

test('an older database with a real social insurance number keeps it', async () => {
  const parsed = await parseHRWorkbook(await databaseWorkbook([
    { 'Emp ID': 7, 'Name English': 'Old Layout', Name: 'قديم', Sector: 'HR Sector', 'Employee Status': 'Active', 'رقم تأميني': 12345678 },
  ]));
  assert.equal(parsed.payload.employees[0].socialInsuranceNumber, '12345678');
  assert.equal(parsed.payload.employees[0].documents.socialInsurance, true);
  assert.equal(parsed.payload.employees[0].sector, 'HR Sector');
});
