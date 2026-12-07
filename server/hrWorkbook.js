import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';

export const HR_IMPORT_SOURCES = [
  'master',
  'payroll',
  'insurance',
  'recruitment',
  'organization',
  'leave',
  'offices',
];
// The monthly payroll sheet arrives at ~37 MB: Excel keeps a styled, empty cell
// for every row down to the end of the grid. The streaming reader stops shortly
// after the last real row, so the file's size does not become parser memory.
export const MAX_HR_WORKBOOK_BYTES = 64 * 1024 * 1024;

const MAX_ROWS_PER_SHEET = 6_000;
const MAX_COLUMNS_PER_SHEET = 90;
const EMPTY_TAIL_ROWS = 100;
const IN_MEMORY_FALLBACK_BYTES = 2 * 1024 * 1024;
const FULL_READ_RETRY_BYTES = 24 * 1024 * 1024;

export class HRWorkbookError extends Error {
  constructor(code, status = 400, details = null) {
    super(code);
    this.name = 'HRWorkbookError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function valueOf(raw) {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) return raw;
  if (typeof raw !== 'object') return raw;
  if (Object.hasOwn(raw, 'result')) return valueOf(raw.result);
  if (Array.isArray(raw.richText)) return raw.richText.map((part) => part.text ?? '').join('');
  if (Object.hasOwn(raw, 'text')) return raw.text;
  if (Object.hasOwn(raw, 'hyperlink')) return raw.hyperlink;
  // Formula errors and unsupported Excel value wrappers must never leak into
  // the UI as "[object Object]". Their neighbouring raw-data column is used
  // as a fallback by the normalizer below.
  return null;
}

function meaningful(value) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

async function readSmallWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);

  return workbook.worksheets.map((worksheet) => {
    const rows = [];
    const lastRow = Math.min(worksheet.rowCount, MAX_ROWS_PER_SHEET);

    for (let rowNumber = 1; rowNumber <= lastRow; rowNumber += 1) {
      const row = worksheet.getRow(rowNumber);
      const values = Array.from({ length: MAX_COLUMNS_PER_SHEET }, (_, index) =>
        valueOf(row.getCell(index + 1).value)
      );
      if (values.some(meaningful)) rows.push({ number: rowNumber, values });
    }

    return { name: String(worksheet.name || '').trim(), rows };
  });
}

/**
 * Stream instead of materialising the workbook. The payroll workbook has over
 * one million formatted rows but only about ninety business rows; a normal
 * in-memory reader would turn formatting into hundreds of MB of empty cells.
 */
export async function readHRWorkbook(bytes) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
  if (!buffer.length) throw new HRWorkbookError('hr_file_empty');
  if (buffer.length > MAX_HR_WORKBOOK_BYTES) {
    throw new HRWorkbookError('hr_file_too_large', 413, { maxBytes: MAX_HR_WORKBOOK_BYTES });
  }

  // Compact workbooks often store every label in sharedStrings.xml after the
  // worksheet entry. ExcelJS's streaming reader then sees the numeric cells
  // but returns null for the names and even the header (the new HR structure
  // and office-distribution files are both written this way). The regular
  // reader is bounded to small files here and preserves those strings.
  if (buffer.length <= IN_MEMORY_FALLBACK_BYTES) {
    try {
      const sheets = await readSmallWorkbook(buffer);
      if (sheets.length) return sheets;
    } catch {
      // Fall through to the streaming reader, which handles unusually large
      // formatted sheets without materialising a million empty rows.
    }
  }

  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([buffer]), {
    entries: 'emit',
    sharedStrings: 'cache',
    styles: 'cache',
    hyperlinks: 'ignore',
    worksheets: 'emit',
  });
  const sheets = [];

  try {
    for await (const worksheet of reader) {
      const rows = [];
      let emptyTail = 0;
      let started = false;

      for await (const row of worksheet) {
        const values = Array.from({ length: MAX_COLUMNS_PER_SHEET }, (_, index) =>
          valueOf(row.getCell(index + 1).value)
        );
        const hasValue = values.some(meaningful);
        if (hasValue) {
          started = true;
          emptyTail = 0;
          rows.push({ number: row.number, values });
        } else if (started) {
          emptyTail += 1;
        }

        if (row.number >= MAX_ROWS_PER_SHEET || (started && emptyTail >= EMPTY_TAIL_ROWS)) break;
      }

      sheets.push({ name: String(worksheet.name || '').trim(), rows });
    }
  } catch (error) {
    // Some valid, compact workbooks write worksheet ZIP entries before their
    // relationship metadata. ExcelJS's streaming reader cannot resolve those
    // files, while its regular reader can. Keep the fallback deliberately
    // small so large, heavily formatted payroll files remain memory-safe.
    if (buffer.length <= IN_MEMORY_FALLBACK_BYTES) {
      try {
        const fallbackSheets = await readSmallWorkbook(buffer);
        if (fallbackSheets.length) return fallbackSheets;
      } catch {
        // Report the original streaming failure below; it is usually clearer.
      }
    }
    throw new HRWorkbookError('hr_file_unreadable', 400, { message: error?.message ?? String(error) });
  }

  if (!sheets.length) throw new HRWorkbookError('hr_file_unreadable');
  return sheets;
}

const cleanText = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

function headerKey(value) {
  return cleanText(value)
    .toLowerCase()
    .replace(/[.`'’_\/\\()\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizedName(value) {
  return cleanText(value)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function asId(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(Math.trunc(value));
  const text = cleanText(value);
  return text.replace(/\.0$/, '');
}

function asNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function asDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value === 'number' && value > 20_000 && value < 80_000) {
    const milliseconds = Math.round((value - 25_569) * 86_400_000);
    return new Date(milliseconds).toISOString().slice(0, 10);
  }
  const text = cleanText(value);
  // A bare 0 / "In-Active" in a date column means "no date" (JS reads "0" as 2000).
  if (!text || PLACEHOLDER_KEYS.has(headerKey(text))) return null;
  const slash = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slash) return `${slash[3]}-${slash[2].padStart(2, '0')}-${slash[1].padStart(2, '0')}`;
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? text : parsed.toISOString().slice(0, 10);
}

function asTime(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    // ExcelJS represents a time-only cell on 1899-12-30. Cairo's historical
    // timezone had a 5-minute component, so Date#toString corrupts :00 into
    // :05. The local hour still reflects the sheet hour; UTC minutes preserve
    // the exact minute stored by Excel.
    return `${String(value.getHours()).padStart(2, '0')}:${String(value.getUTCMinutes()).padStart(2, '0')}`;
  }
  if (typeof value === 'number' && value >= 0 && value < 1) {
    const minutes = Math.round(value * 24 * 60) % (24 * 60);
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  }
  const text = cleanText(value);
  const match = text.match(/^(\d{1,2}):(\d{2})/);
  return match ? `${match[1].padStart(2, '0')}:${match[2]}` : text;
}

function asStatus(value) {
  const key = headerKey(value);
  if (key === 'active') return 'active';
  if (['in active', 'inactive'].includes(key)) return 'inactive';
  if (key === 'done') return 'done';
  if (key === 'hold') return 'hold';
  if (['wait', 'wiat'].includes(key)) return 'wait';
  return key || 'unknown';
}

function recruitmentRole(value) {
  return cleanText(value)
    .replace(/\bvedio\b/gi, 'Video')
    .replace(/\bteamleader\b/gi, 'Team Leader')
    .replace(/\bspecialit\b|\bspecilaist\b/gi, 'Specialist')
    .replace(/\bengenieer\b/gi, 'Engineer')
    .replace(/\bsoftwear\b/gi, 'Software')
    .replace(/\bpowerpi\b/gi, 'Power BI')
    .replace(/\bpremiavira\b/gi, 'Primavera')
    .replace(/\bbim arche\b/gi, 'BIM Arch');
}

function headerIndex(row) {
  const map = new Map();
  row.values.forEach((value, index) => {
    const key = headerKey(value);
    if (key && !map.has(key)) map.set(key, index);
  });
  return map;
}

function findHeader(sheet, groups) {
  return sheet?.rows.find((row) => {
    const keys = new Set(row.values.map(headerKey));
    return groups.every((aliases) => aliases.some((alias) => keys.has(headerKey(alias))));
  }) ?? null;
}

function get(row, map, ...aliases) {
  for (const alias of aliases) {
    const index = map.get(headerKey(alias));
    if (index !== undefined) return row.values[index];
  }
  return null;
}

function getFirstMeaningful(row, map, ...aliases) {
  for (const alias of aliases) {
    const index = map.get(headerKey(alias));
    if (index === undefined) continue;
    const value = row.values[index];
    if (meaningful(value) && String(value).trim() !== '0') return value;
  }
  return null;
}

function asPhone(value) {
  const phone = asId(value).replace(/\s+/g, '');
  // The employee database fills unknown phones with 0, 00 or 000.
  if (phone.replace(/\D/g, '').length < 8) return '';
  return /^1\d{9}$/.test(phone) ? `0${phone}` : phone;
}

// The employee database writes 0 (or a status word) in cells it has no value
// for; those placeholders must not become a bank name, an address or a manager.
const PLACEHOLDER_KEYS = new Set(['0', '00', '000', '-', '--', 'na', 'n a', 'none', 'null', 'in active', 'inactive']);

function asText(value) {
  const text = cleanText(value);
  return PLACEHOLDER_KEYS.has(headerKey(text)) ? '' : text;
}

function asEmail(value) {
  const text = cleanText(value).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? text : '';
}

function firstEmail(row, map, ...aliases) {
  for (const alias of aliases) {
    const email = asEmail(get(row, map, alias));
    if (email) return email;
  }
  return '';
}

/** Excel 0 shows as 1899-12-30, so a birth date that old is "unknown". */
function asPastDate(value) {
  const day = asDate(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(String(day)) && Number(day.slice(0, 4)) < 1920 ? null : day;
}

/**
 * A count formatted as a date in Excel (weekly hours 40 shows as 1900-02-08)
 * reaches the reader as a Date; turn it back into the number in the cell.
 */
function asCount(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const serial = (value.getTime() - Date.UTC(1899, 11, 30)) / 86_400_000;
    // A day-fraction is a duration (8:00 = one third of a day).
    const count = serial < 1 ? serial * 24 : serial;
    return Math.round(count * 100) / 100;
  }
  const number = asNumber(value);
  return number === null || number === 0 ? null : number;
}

// Only all-lowercase words are capitalised, so "WFH" and "Not Applicable" stay.
const titleCase = (text) => text.replace(/\p{L}+/gu, (word) => (word === word.toLowerCase() ? word[0].toUpperCase() + word.slice(1) : word));

function asWorkType(value) {
  const text = asText(value);
  const key = headerKey(text).replace(/\s+/g, '');
  if (key === 'fulltime') return 'Full Time';
  if (key === 'parttime') return 'Part Time';
  if (key === 'freelance') return 'Freelance';
  return text;
}

/** "muslim" and "Muslim" are one answer; Arabic text is left as written. */
function asLabel(value) {
  const text = asText(value);
  return /^[a-z\s-]+$/i.test(text) ? titleCase(text) : text;
}

/**
 * "رقم تأميني" is a document checklist flag (0/1) in the current employee
 * database and a real social insurance number in older files.
 */
function insuranceColumn(value) {
  const id = asId(value);
  if (id === '0' || id === '1' || id === '') return { number: '', onFile: id === '1' };
  return { number: id, onFile: true };
}

function rowsAfter(sheet, header) {
  return sheet.rows.filter((row) => row.number > header.number);
}

function findSheet(sheets, predicate) {
  return sheets.find(predicate) ?? null;
}

function duplicateIds(rows, key) {
  const counts = new Map();
  rows.forEach((row) => counts.set(row[key], (counts.get(row[key]) ?? 0) + 1));
  return [...counts.entries()].filter(([, count]) => count > 1).map(([id]) => id);
}

export function detectHRSource(sheets) {
  if (sheets.some((sheet) => Boolean(findHeader(sheet, [['Emp ID'], ['Name English'], ['Company Email address']])))) {
    return 'master';
  }
  if (sheets.some((sheet) => Boolean(findHeader(sheet, [['كود'], ['اسم الموظف'], ['الرقم التامينى']])))) {
    return 'insurance';
  }
  if (sheets.some((sheet) => Boolean(findHeader(sheet, [['Staff ID'], ['Agent Name'], ['2026 current balance']])))) {
    return 'leave';
  }
  if (sheets.some((sheet) => Boolean(findHeader(sheet, [['اسم المكتب'], ['عدد الوحدات'], ['اسماء الموجودين']])))) {
    return 'offices';
  }
  if (sheets.some((sheet) => Boolean(findHeader(sheet, [['المعرف'], ['معرف المدير المباشر'], ['المسمى الوظيفي']])))) {
    return 'organization';
  }
  if (sheets.some((sheet) => Boolean(findHeader(sheet, [['Emp ID'], ['Employee Name'], ['Job Name'], ['Manager']])))) {
    return 'organization';
  }
  if (
    sheets.some((sheet) =>
      Boolean(findHeader(sheet, [['Number needed'], ['Status'], ['Salary Range']]))
    )
  ) return 'recruitment';
  if (sheets.some((sheet) => Boolean(findHeader(sheet, [['Emp ID'], ['KPI`S CONT'], ['status']])))) {
    return 'payroll';
  }
  throw new HRWorkbookError('hr_source_unknown');
}

function normalizeMaster(sheets) {
  const sheet = findSheet(sheets, (item) =>
    Boolean(findHeader(item, [['Emp ID'], ['Name English'], ['Company Email address']]))
  );
  const header = findHeader(sheet, [['Emp ID'], ['Name English'], ['Employee Status']]);
  if (!sheet || !header) throw new HRWorkbookError('hr_master_layout_invalid');
  const map = headerIndex(header);

  const employees = rowsAfter(sheet, header)
    .map((row) => {
      const employeeCode = asId(get(row, map, 'Emp ID'));
      if (!employeeCode) return null;
      const daysOff = [get(row, map, 'Day off 1'), get(row, map, 'Day off 2')]
        .map(asLabel)
        .filter(Boolean);
      const insurance = insuranceColumn(get(row, map, 'رقم تأميني', 'Social Insurance Number'));
      const graduationYear = asNumber(get(row, map, 'Graduation Year'));
      return {
        employeeCode,
        nameEnglish: cleanText(get(row, map, 'Name English')),
        nameArabic: cleanText(get(row, map, 'Name', 'الاسم')),
        nameKeyEnglish: normalizedName(get(row, map, 'Name English')),
        nameKeyArabic: normalizedName(get(row, map, 'Name', 'الاسم')),
        sector: asText(get(row, map, 'Sector', 'القطاع')),
        department: asText(get(row, map, 'Department', 'القسم')),
        title: asText(get(row, map, 'Title', 'المسمى الوظيفي')),
        // Newer files carry the manager's name beside their job ("Direct
        // Manager" = "CEO", "Direct Manager Name" = "Eng-Taha").
        directManager: asText(get(row, map, 'Direct Manager Name')) || asText(get(row, map, 'Direct Manager')),
        directManagerTitle: map.has(headerKey('Direct Manager Name')) ? asText(get(row, map, 'Direct Manager')) : '',
        hiringDate: asDate(get(row, map, 'Hiring Date')),
        status: asStatus(get(row, map, 'Employee Status')),
        resignationDate: asDate(get(row, map, 'Resgnation Date', 'Resignation Date')),
        workType: asWorkType(get(row, map, 'Work Type')),
        shiftStart: asTime(get(row, map, 'Shift Start')),
        shiftEnd: asTime(get(row, map, 'Shift end')),
        weeklyHours: asCount(get(row, map, 'Weekly hours')),
        daysOff,
        companyEmail: firstEmail(row, map, 'Company Email address', 'Company Email address Form'),
        bankName: asText(get(row, map, 'CIB Name')),
        bankStatus: asText(get(row, map, 'CIB Status')),
        bankAccount: asText(asId(get(row, map, 'CIB Number'))),
        companyPhoneEgypt: asPhone(getFirstMeaningful(row, map, 'company phone number Egypt', 'company phone number Egypt Form')),
        companyPhoneKsa: asPhone(getFirstMeaningful(row, map, 'company phone number KSA', 'company phone number KSA Form')),
        personalEmail: firstEmail(row, map, 'Personal Mail', 'Personal Mail Form'),
        mobile: asPhone(getFirstMeaningful(row, map, 'Mobile Number', 'Mobile Number Form')),
        nationalId: asId(getFirstMeaningful(row, map, 'National ID', 'National ID Form')),
        gender: asLabel(get(row, map, 'Gender')),
        birthDate: asPastDate(get(row, map, 'Birth Date')),
        address: asText(get(row, map, 'Address')) || asText(get(row, map, 'Address Form')),
        maritalStatus: asLabel(get(row, map, 'Marital Status')),
        children: asNumber(get(row, map, 'children')),
        nationality: asLabel(get(row, map, 'Nationality')),
        education: asText(get(row, map, 'Education')),
        graduationYear: graduationYear && graduationYear > 1900 ? graduationYear : null,
        religion: asLabel(get(row, map, 'Religion')),
        militaryStatus: asLabel(get(row, map, 'Military Status')),
        socialInsuranceNumber: insurance.number,
        documents: {
          socialInsurance: insurance.onFile,
          id: Boolean(asNumber(get(row, map, 'ID'))),
          photo: Boolean(asNumber(get(row, map, 'Photo'))),
          graduation: Boolean(asNumber(get(row, map, 'Graduation'))),
          military: Boolean(asNumber(get(row, map, 'Military'))),
          workCertificate: Boolean(asNumber(get(row, map, 'كعب عمل'))),
          criminalRecord: Boolean(asNumber(get(row, map, 'Criminal Record'))),
          experienceCertificates: Boolean(asNumber(get(row, map, 'شهادات الخبرة'))),
          birthCertificate: Boolean(asNumber(get(row, map, 'birth'))),
          contract: Boolean(asNumber(get(row, map, 'Contract'))),
          application: Boolean(asNumber(get(row, map, 'Applcation'))),
          cv: Boolean(asNumber(get(row, map, 'CV'))),
          collectionStatus: asText(get(row, map, 'Document Collection')),
          completionRate: asNumber(get(row, map, 'Document Rate')),
        },
      };
    })
    .filter(Boolean);

  return {
    payload: { employees },
    summary: {
      rows: employees.length,
      active: employees.filter((employee) => employee.status === 'active').length,
      inactive: employees.filter((employee) => employee.status === 'inactive').length,
      sectors: new Set(employees.map((employee) => employee.sector).filter(Boolean)).size,
      withSector: employees.filter((employee) => employee.sector).length,
    },
    warnings: duplicateIds(employees, 'employeeCode').map((id) => ({ code: 'duplicate_employee_code', id })),
  };
}

function normalizePayroll(sheets) {
  const sheet = findSheet(sheets, (item) => Boolean(findHeader(item, [['Emp ID'], ['KPI`S CONT'], ['status']])));
  const header = findHeader(sheet, [['Emp ID'], ['Name English'], ['status']]);
  if (!sheet || !header) throw new HRWorkbookError('hr_payroll_layout_invalid');
  const map = headerIndex(header);
  const secondHeader = sheet.rows.find((row) => row.number > header.number && row.number <= header.number + 2);
  const detailKeys = secondHeader?.values.map(headerKey) ?? [];
  const totalIndex = detailKeys.findIndex((value) => value === 'total');
  // The in-memory reader repeats a merged cell on every row it covers, so the
  // vertically merged "KPI`S CONT" (YES/NO) heading shows up on this row too.
  const kpiIndex = detailKeys.findIndex((value) => value.includes('kpi') && !value.includes('cont'));
  const baseIndex = totalIndex > 1 ? totalIndex - 2 : Math.max(8, kpiIndex - 1);

  const employees = rowsAfter(sheet, secondHeader ?? header)
    .map((row) => {
      const employeeCode = asId(get(row, map, 'Emp ID'));
      if (!employeeCode) return null;
      return {
        employeeCode,
        sequence: asId(get(row, map, 'NO.')),
        nameEnglish: cleanText(get(row, map, 'Name English')),
        title: cleanText(get(row, map, 'Title')),
        department: cleanText(get(row, map, 'Department')),
        hiringDate: asDate(get(row, map, 'Hiring Date')),
        status: asStatus(get(row, map, 'status')),
        kpiContract: headerKey(get(row, map, 'KPI`S CONT')).startsWith('yes'),
        baseSalary: asNumber(row.values[baseIndex]),
        kpiAmount: asNumber(row.values[kpiIndex]),
        totalSalary: asNumber(row.values[totalIndex]),
      };
    })
    .filter(Boolean);

  return {
    payload: { employees },
    summary: {
      rows: employees.length,
      active: employees.filter((employee) => employee.status === 'active').length,
      totalPayroll: employees.reduce((sum, employee) => sum + (employee.totalSalary ?? 0), 0),
    },
    warnings: duplicateIds(employees, 'employeeCode').map((id) => ({ code: 'duplicate_employee_code', id })),
  };
}

function normalizeInsurance(sheets) {
  const insuranceSheet = findSheet(sheets, (sheet) =>
    Boolean(findHeader(sheet, [['كود'], ['اسم الموظف'], ['الرقم التامينى']]))
  );
  const insuranceHeader = findHeader(insuranceSheet, [['كود'], ['اسم الموظف'], ['الرقم التامينى']]);
  if (!insuranceSheet || !insuranceHeader) throw new HRWorkbookError('hr_insurance_layout_invalid');
  const map = headerIndex(insuranceHeader);

  const insurance = rowsAfter(insuranceSheet, insuranceHeader)
    .map((row) => {
      const employeeCode = asId(get(row, map, 'كود'));
      if (!employeeCode) return null;
      return {
        employeeCode,
        nameArabic: cleanText(get(row, map, 'اسم الموظف')),
        insuredTitle: cleanText(get(row, map, 'المسمي الوظيفي التامينى')),
        title: cleanText(get(row, map, 'الوظيفة')),
        department: cleanText(get(row, map, 'القسم')),
        insuredCompany: cleanText(get(row, map, 'الشركة المؤمن بها')),
        nationalId: asId(get(row, map, 'رقم بطاقة')),
        phone: cleanText(get(row, map, 'رقم الهاتف')),
        hiringDate: asDate(get(row, map, 'تاريخ التعين')),
        insuranceNumber: asId(get(row, map, 'الرقم التامينى')),
        insuranceStartDate: asDate(get(row, map, 'تاريخ دخول التامين')),
        insuranceEndDate: asDate(get(row, map, 'تاريخ انتهاء الاشتراك التاميني')),
        paymentMethod: cleanText(get(row, map, 'الية استلام الراتب')),
        payrollCompany: cleanText(get(row, map, 'شركة تحويل الراتب')),
        insuranceOffice: cleanText(get(row, map, 'مكتب التامينات')),
        actualSalary: asNumber(get(row, map, 'الراتب الفعلي')),
        salaryWithAllowances: asNumber(get(row, map, 'الراتب بالبدلات')),
        insuredSalary: asNumber(get(row, map, 'الراتب التاميني')),
        subscriptionSalary: asNumber(get(row, map, 'اجر الاشتراك التامينى الشهرى')),
        status: cleanText(get(row, map, 'الحاله')),
        employeeShare: asNumber(get(row, map, 'الاشتراك التامينى الشهرى حصة العامل')),
        employerShare: asNumber(get(row, map, 'الاشتراك التامينى الشهرى حصة صاحب العمل')),
        taxBracket: cleanText(get(row, map, 'الشريحة الضريبية')),
        annualTax: asNumber(get(row, map, 'الضريبه السنويه')),
        monthlyTax: asNumber(get(row, map, 'الضريبه الشهريه')),
      };
    })
    .filter(Boolean);

  const taxSheet = findSheet(sheets, (sheet) =>
    Boolean(findHeader(sheet, [['الرقم القومى'], ['الرقم التامينى'], ['الإجمالي']]))
  );
  const taxHeader = findHeader(taxSheet, [['الرقم القومى'], ['الرقم التامينى'], ['الإجمالي']]);
  const tax = taxHeader
    ? rowsAfter(taxSheet, taxHeader)
        .map((row) => {
          const taxMap = headerIndex(taxHeader);
          const nationalId = asId(get(row, taxMap, 'الرقم القومى'));
          if (!nationalId) return null;
          const months = {};
          taxHeader.values.forEach((heading, index) => {
            const key = cleanText(heading);
            if (/2026/.test(key) && !/Q\d/i.test(key)) months[key] = asNumber(row.values[index]);
          });
          return {
            nationalId,
            nameArabic: cleanText(get(row, taxMap, 'الاسم رباعى بالعربى كما في البطاقة')),
            insuranceNumber: asId(get(row, taxMap, 'الرقم التامينى')),
            insuranceJoinDate: asDate(get(row, taxMap, 'تاريخ الالتحاق بالتامينات')),
            months,
            total: asNumber(get(row, taxMap, 'الإجمالي')),
          };
        })
        .filter(Boolean)
    : [];

  return {
    payload: { insurance, tax },
    summary: { rows: insurance.length, taxRows: tax.length, insured: insurance.filter((row) => row.insuranceNumber).length },
    warnings: duplicateIds(insurance, 'employeeCode').map((id) => ({ code: 'duplicate_employee_code', id })),
  };
}

function normalizeRecruitment(sheets) {
  const candidates = sheets
    .map((sheet) => ({
      sheet,
      header: findHeader(sheet, [['Number needed'], ['Status'], ['Salary Range']]),
    }))
    .filter((item) => item.header);
  const selected = candidates.find((item) =>
    item.header.values.some((value) => headerKey(value).includes('accepted numb'))
  ) ?? candidates.at(-1);
  if (!selected) throw new HRWorkbookError('hr_recruitment_layout_invalid');
  const map = headerIndex(selected.header);
  const period = cleanText(selected.sheet.rows.find((row) => row.number < selected.header.number)?.values.find(meaningful))
    || selected.sheet.name;
  const requests = rowsAfter(selected.sheet, selected.header)
    .map((row) => {
      const sequence = asId(get(row, map, 'NO.'));
      const role = recruitmentRole(get(row, map, 'Total'));
      if (!sequence || !role) return null;
      return {
        // Sequence numbers are duplicated in the live workbook (46 and 47).
        // The physical row keeps every request independently editable while
        // `sequence` remains the human-facing report number.
        id: `${period}:${sequence}:${row.number}`,
        sequence,
        role,
        numberNeeded: asNumber(get(row, map, 'Number needed')) ?? 0,
        accepted: asNumber(get(row, map, 'Accepted NUMB.')) ?? 0,
        feedback: cleanText(get(row, map, 'FeedBack')),
        department: cleanText(get(row, map, 'Department')),
        vacancyReason: cleanText(get(row, map, 'Vacancy Reason')),
        status: asStatus(get(row, map, 'Status')),
        priority: headerKey(get(row, map, 'priority')),
        seniority: cleanText(get(row, map, 'Seniority')),
        location: cleanText(get(row, map, 'Location')),
        assignedTo: [get(row, map, 'Assigned to I'), get(row, map, 'Assigned to II')]
          .map(cleanText)
          .filter(Boolean),
        hiringPeriodDays: asNumber(get(row, map, 'Hiring Period')),
        activeDate: asDate(get(row, map, 'Active Date')),
        dueDate: asDate(get(row, map, 'Due date / Time of hire')),
        actualHiringDate: asDate(get(row, map, 'Actual Hiring Date')),
        receivedRequirements: asStatus(get(row, map, 'Received Requirements')),
        published: asStatus(get(row, map, 'Published')),
        receivedCandidates: asStatus(get(row, map, 'Received Candidate')),
        salaryRange: cleanText(get(row, map, 'Salary Range')),
        actualSalary: cleanText(get(row, map, 'Actual Salary')),
        interviewer: cleanText(get(row, map, 'Interviewer')),
        validation: cleanText(get(row, map, 'Validation')),
      };
    })
    .filter(Boolean);
  return {
    payload: { requests, period },
    summary: {
      rows: requests.length,
      open: requests.filter((item) => item.status === 'active').length,
      onHold: requests.filter((item) => item.status === 'hold').length,
      done: requests.filter((item) => ['done', 'hired'].includes(item.status)).length,
      needed: requests.reduce((sum, item) => sum + item.numberNeeded, 0),
      accepted: requests.reduce((sum, item) => sum + item.accepted, 0),
    },
    warnings: duplicateIds(requests, 'sequence').map((id) => ({ code: 'duplicate_recruitment_sequence', id })),
  };
}

function normalizeOrganization(sheets) {
  const sheet = findSheet(sheets, (item) => Boolean(
    findHeader(item, [['المعرف'], ['معرف المدير المباشر'], ['المسمى الوظيفي']])
    || findHeader(item, [['Emp ID'], ['Employee Name'], ['Job Name'], ['Manager']])
  ));
  const header = findHeader(sheet, [['المعرف'], ['معرف المدير المباشر'], ['المسمى الوظيفي']])
    || findHeader(sheet, [['Emp ID'], ['Employee Name'], ['Job Name'], ['Manager']]);
  if (!sheet || !header) throw new HRWorkbookError('hr_organization_layout_invalid');
  const map = headerIndex(header);
  const englishLayout = map.has(headerKey('Emp ID'));
  const positions = rowsAfter(sheet, header)
    .map((row) => {
      const employeeCode = asId(get(row, map, 'Emp ID'));
      const id = asId(get(row, map, 'المعرف')) || (employeeCode ? `employee:${employeeCode}` : '');
      if (!id) return null;
      const rawEmployeeName = cleanText(get(row, map, 'اسم الموظف', 'Employee Name'));
      const employeeName = normalizedName(rawEmployeeName) === 'جديد' ? '' : rawEmployeeName;
      return {
        id,
        managerPositionId: asId(get(row, map, 'معرف المدير المباشر')) || null,
        title: cleanText(get(row, map, 'المسمى الوظيفي', 'Job Name')),
        employeeName,
        employeeNameKey: normalizedName(employeeName),
        employeeCode: employeeCode || null,
        departmentCode: cleanText(get(row, map, 'القسم', 'Department')),
        color: cleanText(get(row, map, 'لون مخصص (اختياري)')).replace(/^#/, '') || null,
        reportingNames: englishLayout
          ? [
              cleanText(get(row, map, 'Team Leader')),
              cleanText(get(row, map, 'Supervisor')),
              cleanText(get(row, map, 'Manager')),
            ].filter((value) => value && !/^-+$/.test(value))
          : [],
      };
    })
    .filter(Boolean);

  if (englishLayout) {
    const skeleton = (value) => normalizedName(value)
      .replace(/\b(eng|engineer|mr|mrs|ms)\b/g, ' ')
      .replace(/abdul rahman/g, 'abdulrahman')
      .split(' ')
      .filter(Boolean)
      .map((token) => token.replace(/[aeiouy]/g, ''));
    const managerFor = (name, position) => {
      const wanted = skeleton(name);
      if (!wanted.length) return null;
      const matches = positions.filter((candidate) => {
        if (candidate.id === position.id) return false;
        const available = skeleton(candidate.employeeName);
        return wanted.every((token) => available.some((part) => part === token || part.startsWith(token) || token.startsWith(part)));
      });
      return matches.length === 1 ? matches[0].id : null;
    };
    for (const position of positions) {
      position.managerPositionId = position.reportingNames
        .map((name) => managerFor(name, position))
        .find(Boolean) ?? null;
      delete position.reportingNames;
    }
  }

  return {
    payload: { positions },
    summary: {
      rows: positions.length,
      filled: positions.filter((position) => position.employeeName).length,
      vacancies: positions.filter((position) => !position.employeeName).length,
    },
    warnings: duplicateIds(positions, 'id').map((id) => ({ code: 'duplicate_position_id', id })),
  };
}

function normalizeLeave(sheets) {
  const balanceSheet = sheets
    .filter((item) => Boolean(findHeader(item, [['Staff ID'], ['Agent Name'], ['2026 current balance']])))
    .sort((left, right) => right.rows.length - left.rows.length)[0] ?? null;
  const balanceHeader = findHeader(balanceSheet, [['Staff ID'], ['Agent Name'], ['2026 current balance']]);
  // Overview repeats the same record headers for one selected employee. The
  // source of truth is the longest matching sheet ("Updates" in the supplied
  // workbook), otherwise only that employee's 27 rows would be imported.
  const updatesSheet = sheets
    .filter((item) => Boolean(findHeader(item, [['Staff ID'], ['Date'], ['Code']])))
    .sort((left, right) => right.rows.length - left.rows.length)[0] ?? null;
  const updatesHeader = findHeader(updatesSheet, [['Staff ID'], ['Date'], ['Code']]);
  if (!balanceSheet || !balanceHeader || !updatesSheet || !updatesHeader) {
    throw new HRWorkbookError('hr_leave_layout_invalid');
  }

  const balanceMap = headerIndex(balanceHeader);
  const balances = rowsAfter(balanceSheet, balanceHeader)
    .map((row) => {
      const employeeCode = asId(getFirstMeaningful(row, balanceMap, 'Staff ID2', 'Staff ID'));
      if (!employeeCode) return null;
      return {
        employeeCode,
        employeeName: cleanText(get(row, balanceMap, 'Agent Name')),
        title: cleanText(get(row, balanceMap, 'Project')),
        hiringDate: asDate(get(row, balanceMap, 'Hiring date')),
        status: asStatus(get(row, balanceMap, 'Status')),
        teamLeader: cleanText(get(row, balanceMap, 'Team Leader')),
        supervisor: cleanText(get(row, balanceMap, 'Supervisor')),
        carriedAnnual: asNumber(get(row, balanceMap, 'Transferred Balance From 2025')),
        annualEntitlement: asNumber(get(row, balanceMap, '2026 current balance')),
        annualAccrued: asNumber(get(row, balanceMap, 'YTD limit')),
        annualRemaining: asNumber(get(row, balanceMap, 'Total Remaining')),
        sickEntitlement: asNumber(get(row, balanceMap, 'Sick Balance')),
        sickUsed: asNumber(get(row, balanceMap, 'Total Sick Consumption')),
        sickRemaining: asNumber(get(row, balanceMap, 'Remaining Sick')),
        annualUsed: asNumber(get(row, balanceMap, 'Total Consumption per Employee')),
        availableNow: asNumber(get(row, balanceMap, 'Remaining')),
      };
    })
    .filter(Boolean);

  const updatesMap = headerIndex(updatesHeader);
  const records = rowsAfter(updatesSheet, updatesHeader)
    .map((row) => {
      const employeeCode = asId(get(row, updatesMap, 'Staff ID'));
      const date = asDate(get(row, updatesMap, 'Date'));
      const code = cleanText(get(row, updatesMap, 'Code'));
      if (!employeeCode || !date || !code) return null;
      return {
        id: `${employeeCode}:${date}:${row.number}`,
        employeeCode,
        employeeName: cleanText(get(row, updatesMap, 'Agent Name')),
        date,
        code,
        days: /^half\b/i.test(code) ? 0.5 : 1,
        comment: cleanText(get(row, updatesMap, 'Comment')),
      };
    })
    .filter(Boolean);

  const duplicateKeys = new Map();
  for (const record of records) {
    const key = `${record.employeeCode}:${record.date}:${headerKey(record.code)}`;
    duplicateKeys.set(key, (duplicateKeys.get(key) ?? 0) + 1);
  }
  const warnings = [...duplicateKeys.entries()]
    .filter(([, count]) => count > 1)
    .map(([id]) => ({ code: 'duplicate_leave_record', id }));
  return {
    payload: { balances, records, year: 2026 },
    summary: {
      rows: balances.length,
      employees: balances.length,
      records: records.length,
      annualDays: records.filter((record) => /annual/i.test(record.code)).reduce((sum, record) => sum + record.days, 0),
      sickDays: records.filter((record) => /^sick/i.test(record.code)).reduce((sum, record) => sum + record.days, 0),
    },
    warnings,
  };
}

function normalizeOffices(sheets) {
  const rooms = [];
  const warnings = [];
  const departmentFor = (name) => {
    const key = normalizedName(name);
    if (key.includes('موارد')) return 'hr';
    if (key.includes('حساب')) return 'finance';
    if (key.includes('مبيعات')) return 'sales';
    if (key.includes('marketing')) return 'marketing';
    if (key.includes('عمليات')) return 'operations';
    if (key === 'it') return 'it';
    return null;
  };

  for (const sheet of sheets) {
    const header = findHeader(sheet, [['اسم المكتب'], ['عدد الوحدات'], ['اسماء الموجودين']]);
    if (!header) continue;
    const map = headerIndex(header);
    for (const row of rowsAfter(sheet, header)) {
      const nameAr = cleanText(get(row, map, 'اسم المكتب'));
      if (!nameAr) continue;
      const units = Math.max(0, Math.round(asNumber(get(row, map, 'عدد الوحدات')) ?? 0));
      const rawNames = cleanText(get(row, map, 'اسماء الموجودين'));
      const prayer = normalizedName(nameAr).includes('اجتماعات') && normalizedName(rawNames).includes('مصلي');
      const occupants = prayer ? [] : rawNames.split(/\s*[+\-]\s*/).map(cleanText).filter(Boolean);
      const statedAvailable = Math.max(0, Math.round(asNumber(get(row, map, 'عدد الوحدات المتاحة')) ?? 0));
      const free = Math.max(0, units - occupants.length);
      if (occupants.length + statedAvailable !== units) {
        warnings.push({ code: 'office_count_reconciled', id: `${sheet.name}:${nameAr}` });
      }
      const rawZone = cleanText(sheet.name);
      rooms.push({
        zone: /^مكتب\s*[اأإآ]$/.test(rawZone) ? 'مكتب 1' : rawZone,
        nameAr,
        department: departmentFor(nameAr),
        kind: prayer ? 'prayer' : 'workroom',
        units,
        occupants: occupants.slice(0, units),
        free,
        note: cleanText(get(row, map, 'تعديلات')) || null,
      });
    }
  }
  if (!rooms.length) throw new HRWorkbookError('hr_offices_layout_invalid');
  return {
    payload: { rooms },
    summary: {
      rows: rooms.length,
      rooms: rooms.length,
      units: rooms.reduce((sum, room) => sum + room.units, 0),
      occupants: rooms.reduce((sum, room) => sum + room.occupants.length, 0),
      free: rooms.reduce((sum, room) => sum + room.free, 0),
    },
    warnings,
  };
}

const NORMALIZERS = {
  master: normalizeMaster,
  payroll: normalizePayroll,
  insurance: normalizeInsurance,
  recruitment: normalizeRecruitment,
  organization: normalizeOrganization,
  leave: normalizeLeave,
  offices: normalizeOffices,
};

export async function parseHRWorkbook(bytes, requestedSource = 'auto') {
  if (requestedSource !== 'auto' && !HR_IMPORT_SOURCES.includes(requestedSource)) {
    throw new HRWorkbookError('hr_source_invalid');
  }
  let sheets = await readHRWorkbook(bytes);
  let detectedSource;
  try {
    detectedSource = detectHRSource(sheets);
  } catch (error) {
    // A full employee database with photos or many sheets passes the 2 MB
    // in-memory limit, and the streaming reader then loses text cells kept in
    // sharedStrings.xml — the headers vanish. Retry once with the full reader.
    const size = Buffer.isBuffer(bytes) ? bytes.length : Buffer.byteLength(bytes ?? []);
    if (size <= IN_MEMORY_FALLBACK_BYTES || size > FULL_READ_RETRY_BYTES) throw error;
    sheets = await readSmallWorkbook(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
    detectedSource = detectHRSource(sheets);
  }
  if (requestedSource !== 'auto' && requestedSource !== detectedSource) {
    throw new HRWorkbookError('hr_source_mismatch', 409, { requestedSource, detectedSource });
  }
  const normalized = NORMALIZERS[detectedSource](sheets);
  return {
    source: detectedSource,
    sheetNames: sheets.map((sheet) => sheet.name),
    ...normalized,
  };
}

export const __test = { asDate, asId, asNumber, asStatus, headerKey, normalizedName };
