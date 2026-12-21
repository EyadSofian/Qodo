/**
 * Closed days for the training plan. Islamic dates follow the Umm al-Qura
 * calendar and can move by a day with the moon sighting. `closed` = no
 * sessions; `work` = sessions run as usual but no round starts.
 *
 * The same rows as course-planner/calendar.json (Operation AI).
 */

export const CALENDAR = {
  days: [
    { from: '2027-01-07', to: '2027-01-07', name: 'عيد الميلاد القبطي', country: 'EG', policy: 'work' },
    { from: '2027-01-25', to: '2027-01-25', name: 'ثورة 25 يناير', country: 'EG', policy: 'work', maybe: '2027-01-28' },
    { from: '2027-02-22', to: '2027-02-22', name: 'يوم التأسيس', country: 'SA', policy: 'work' },
    { from: '2027-03-09', to: '2027-03-12', name: 'عيد الفطر', country: 'SA', policy: 'closed' },
    { from: '2027-03-09', to: '2027-03-12', name: 'عيد الفطر', country: 'EG', policy: 'closed' },
    { from: '2027-03-13', to: '2027-03-13', name: 'عيد الفطر (هامش رؤية الهلال)', country: 'SA', policy: 'closed' },
    { from: '2027-04-25', to: '2027-04-25', name: 'عيد تحرير سيناء', country: 'EG', policy: 'work', maybe: '2027-04-29' },
    { from: '2027-05-01', to: '2027-05-01', name: 'عيد العمال', country: 'EG', policy: 'work' },
    { from: '2027-05-03', to: '2027-05-03', name: 'شم النسيم', country: 'EG', policy: 'work' },
    { from: '2027-05-15', to: '2027-05-18', name: 'عرفة وعيد الأضحى', country: 'SA', policy: 'closed' },
    { from: '2027-05-15', to: '2027-05-19', name: 'عرفة وعيد الأضحى', country: 'EG', policy: 'closed' },
    { from: '2027-05-19', to: '2027-05-19', name: 'عيد الأضحى (هامش رؤية الهلال)', country: 'SA', policy: 'closed' },
    { from: '2027-06-06', to: '2027-06-06', name: 'رأس السنة الهجرية', country: 'EG', policy: 'work', maybe: '2027-06-10' },
    { from: '2027-06-30', to: '2027-06-30', name: 'ثورة 30 يونيو', country: 'EG', policy: 'work', maybe: '2027-07-01' },
    { from: '2027-07-23', to: '2027-07-23', name: 'ثورة 23 يوليو', country: 'EG', policy: 'work' },
    { from: '2027-08-14', to: '2027-08-14', name: 'المولد النبوي', country: 'EG', policy: 'work' },
    { from: '2027-09-23', to: '2027-09-23', name: 'اليوم الوطني السعودي', country: 'SA', policy: 'work' },
    { from: '2027-10-06', to: '2027-10-06', name: 'عيد القوات المسلحة', country: 'EG', policy: 'work', maybe: '2027-10-07' },
    { from: '2028-02-26', to: '2028-03-01', name: 'عيد الفطر', country: 'SA', policy: 'closed' },
  ],
  quiet: [
    { from: '2027-02-08', to: '2027-03-08', name: 'رمضان' },
    { from: '2028-01-28', to: '2028-02-25', name: 'رمضان' },
  ],
};
