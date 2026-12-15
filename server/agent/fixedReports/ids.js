/**
 * The fixed report templates by id, with the Arabic name people read — kept
 * apart from ./index.js so the schedules (../schedules.js) can check a
 * template without loading every report (and without an import cycle).
 */
export const FIXED_REPORT_NAMES = {
  sales: 'تقرير المبيعات (صورتين)',
  marketing: 'تقرير التسويق اليومي',
  leads: 'توزيع الليدز وأداء التحويل',
  productivity: 'إنتاجية اليوم السابق',
  attendance: 'تقرير الحضور اليومي',
  mobde3: 'منشورات Mobde3 اليومية',
};

export const FIXED_REPORT_IDS = Object.keys(FIXED_REPORT_NAMES);
