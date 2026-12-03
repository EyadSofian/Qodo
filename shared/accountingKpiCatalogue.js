/** Monthly accounting starting templates. Targets are editable on each scorecard. */
const roles = [
  [
    "accounting_manager", "manager", "مدير المحاسبة", "Accounting manager",
    [
      ["close", "الإقفال الشهري في الموعد", "On-time monthly close", 25, 1],
      ["accuracy", "دقة التقارير المالية", "Financial reporting accuracy", 20, 0.99],
      ["reconciliations", "اكتمال التسويات الشهرية", "Monthly reconciliations completed", 20, 1],
      ["compliance", "الالتزام بالمواعيد الرقابية والضريبية", "On-time compliance deliverables", 15, 1],
      ["controls", "تنفيذ مراجعات الرقابة الداخلية", "Internal control reviews completed", 10, 1],
      ["team", "إنجاز خطة عمل الفريق", "Team work plan completion", 10, 0.95],
    ],
  ],
  [
    "general_accountant", "employee", "محاسب عام", "General accountant",
    [
      ["entries", "دقة القيود المحاسبية", "Journal entry accuracy", 25, 0.99],
      ["posting", "تسجيل العمليات في الموعد", "Transactions posted on time", 20, 0.98],
      ["reconciliations", "إنجاز التسويات المطلوبة", "Required reconciliations completed", 20, 1],
      ["close", "تسليم ملفات الإقفال في الموعد", "On-time close schedules", 15, 1],
      ["evidence", "اكتمال المستندات المؤيدة", "Supporting document completeness", 10, 1],
      ["corrections", "إغلاق ملاحظات المراجعة في الموعد", "Audit findings resolved on time", 10, 0.95],
    ],
  ],
  [
    "receivables_accountant", "employee", "محاسب عملاء وتحصيل", "Accounts receivable accountant",
    [
      ["billing", "دقة فواتير العملاء", "Customer invoice accuracy", 25, 0.99],
      ["collection", "تحقيق خطة التحصيل المعتمدة", "Approved collection plan achievement", 20, 1],
      ["allocation", "تخصيص المتحصلات في الموعد", "Receipts allocated on time", 20, 0.98],
      ["reconciliation", "تسوية أرصدة العملاء", "Customer balances reconciled", 15, 1],
      ["aging", "تحديث أعمار الديون وخطة المتابعة", "Aging and follow-up plan updated", 10, 1],
      ["disputes", "حل فروق العملاء في الموعد", "Customer discrepancies resolved on time", 10, 0.95],
    ],
  ],
  [
    "payables_accountant", "employee", "محاسب موردين", "Accounts payable accountant",
    [
      ["invoices", "دقة تسجيل فواتير الموردين", "Supplier invoice accuracy", 25, 0.99],
      ["matching", "مطابقة الفاتورة بالمستندات والموافقات", "Invoice matching and approvals", 20, 1],
      ["payments", "سداد الالتزامات المعتمدة في الموعد", "Approved liabilities paid on time", 20, 0.98],
      ["reconciliations", "تسوية حسابات الموردين", "Supplier accounts reconciled", 15, 1],
      ["duplicates", "فحص ازدواجية الفواتير قبل السداد", "Duplicate invoice checks completed", 10, 1],
      ["close", "اكتمال مستحقات الموردين للإقفال", "Payables close schedules completed", 10, 1],
    ],
  ],
  [
    "treasury_accountant", "employee", "محاسب خزينة", "Treasury accountant",
    [
      ["cash", "دقة أرصدة النقدية والبنوك", "Cash and bank balance accuracy", 25, 1],
      ["reconciliations", "إنجاز التسويات البنكية في الموعد", "On-time bank reconciliations", 20, 1],
      ["payments", "تنفيذ المدفوعات المعتمدة في الموعد", "Approved payments executed on time", 20, 0.98],
      ["forecast", "إعداد توقعات التدفق النقدي في الموعد", "Cash flow forecasts delivered on time", 15, 1],
      ["documents", "اكتمال مستندات التحصيل والصرف", "Receipt and payment documents complete", 10, 1],
      ["controls", "الالتزام بالموافقات وضوابط النقدية", "Cash approval controls followed", 10, 1],
    ],
  ],
  [
    "tax_payroll_accountant", "employee", "محاسب ضرائب ورواتب", "Tax and payroll accountant",
    [
      ["accuracy", "دقة احتساب الرواتب والضرائب", "Payroll and tax calculation accuracy", 25, 0.995],
      ["filing", "تقديم الإقرارات في الموعد", "Returns filed on time", 20, 1],
      ["payroll", "تسليم الرواتب المعتمدة في الموعد", "Approved payroll delivered on time", 20, 1],
      ["reconciliation", "تسوية الرواتب والضرائب مع الأستاذ", "Payroll and tax ledger reconciliation", 15, 1],
      ["documents", "اكتمال ملفات ومستندات الامتثال", "Compliance documentation complete", 10, 1],
      ["resolution", "معالجة فروق الرواتب والضرائب في الموعد", "Payroll and tax discrepancies resolved on time", 10, 0.95],
    ],
  ],
];

export const ACCOUNTING_KPI_TEMPLATES = roles.map(([id, audience, ar, en, indicators]) => ({
  id, audience, ar, en,
  department: 'finance',
  subteam: '',
  descAr: 'قالب محاسبة مبدئي من 100 نقطة. تُراجع المستهدفات حسب خطة العمل المعتمدة لكل شهر.',
  descEn: 'A 100-point accounting starting template. Review targets against the approved monthly work plan.',
  sourceFile: 'Accounting starting templates v1',
  checklistMode: 'none',
  groups: indicators.map(([key, ar, en, weight, target]) => ({
    id: key, ar, en, weight, minimumRatio: null, incentiveBands: null, checklist: [],
    kpis: [{
      id: key, ar, en, weight: 1, direction: 'higher', target, unit: '%', inputScale: 100,
      definition: ar,
      source: 'تقارير Odoo والمستندات المعتمدة وسجل المواعيد',
      formula: 'الفعلي ÷ المستهدف، بحد أقصى 100%',
      bands: null,
    }],
  })),
}));
