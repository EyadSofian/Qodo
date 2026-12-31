import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import { PROJECT_STRINGS } from './i18nProjects';
import { learningProductionString } from './learningProduction/strings';

export type Lang = 'ar' | 'en';

/**
 * Arabic here is Modern Standard Arabic — clear and everyday, not dialect and
 * not stiff officialese. One deliberate exception: «الإيميل», which is what
 * people at Engosoft actually write, rather than «البريد الإلكتروني».
 */
const CORE_STRINGS = {
  /* ── generic ─────────────────────────────────────────────── */
  'common.save': { ar: 'حفظ', en: 'Save' },
  'common.cancel': { ar: 'إلغاء', en: 'Cancel' },
  'common.add': { ar: 'إضافة', en: 'Add' },
  'common.send': { ar: 'إرسال', en: 'Send' },
  'common.edit': { ar: 'تعديل', en: 'Edit' },
  'common.delete': { ar: 'حذف', en: 'Delete' },
  'common.close': { ar: 'إغلاق', en: 'Close' },
  'common.search': { ar: 'بحث', en: 'Search' },
  'common.all': { ar: 'الكل', en: 'All' },
  'common.none': { ar: 'لا شيء', en: 'None' },
  'common.optional': { ar: 'اختياري', en: 'Optional' },
  'common.required': { ar: 'مطلوب', en: 'Required' },
  'common.you': { ar: 'أنت', en: 'You' },
  'common.refresh': { ar: 'تحديث', en: 'Refresh' },
  'common.openNewTab': { ar: 'فتح في تبويب جديد', en: 'Open in a new tab' },
  'common.back': { ar: 'رجوع', en: 'Back' },
  'common.home': { ar: 'الصفحة الرئيسية', en: 'Home' },
  'assistant.approve': { ar: 'موافق، نفّذ', en: 'Approve and run' },
  'assistant.rateLimited': { ar: 'طلبات كتير في وقت قصير — استنى دقيقة وجرّب تاني.', en: 'Too many requests in a short time — wait a minute and try again.' },
  'sso.signingIn': { ar: 'بندخّلك بحسابك…', en: 'Signing you in…' },
  'sso.failedTitle': { ar: 'مقدرناش ندخّلك', en: 'We could not sign you in' },
  'sso.failedBody': {
    ar: 'التطبيق ده مش متاح لحسابك، أو الدخول الموحّد مش مضبوط. كلّم مسؤول النظام.',
    en: 'This app is not open to your account, or single sign-on is not set up. Ask an administrator.',
  },
  'common.loading': { ar: 'جارٍ التحميل…', en: 'Loading…' },
  'common.unknown': { ar: 'غير معروف', en: 'Unknown' },
  'common.removedUser': { ar: 'مستخدم محذوف', en: 'Removed user' },

  'mail.title': { ar: 'Qodo Mail', en: 'Qodo Mail' },
  'chat.title': { ar: 'Qodo Chat', en: 'Qodo Chat' },
  'chat.short': { ar: 'الشات', en: 'Chat' },
  'calendar.title': { ar: 'التقويم', en: 'Calendar' },

  /* ── auth ────────────────────────────────────────────────── */
  'auth.tagline': { ar: 'جميع تطبيقات إنجوسوفت في مكان واحد', en: 'Every Engosoft app in one place' },
  'auth.signIn': { ar: 'تسجيل الدخول', en: 'Sign in' },
  'auth.signInHint': { ar: 'أدخل بيانات حسابك في المساحة.', en: 'Enter your workspace account details.' },
  'auth.email': { ar: 'الإيميل', en: 'Email' },
  'auth.password': { ar: 'كلمة المرور', en: 'Password' },
  'auth.signingIn': { ar: 'جارٍ تسجيل الدخول…', en: 'Signing in…' },
  'auth.submit': { ar: 'دخول', en: 'Sign in' },
  'auth.forgot': {
    ar: 'نسيت كلمة المرور؟',
    en: 'Forgot your password?',
  },
  'auth.forgotTitle': { ar: 'استعادة كلمة المرور', en: 'Reset your password' },
  'auth.forgotHint': { ar: 'أدخل إيميل حسابك وسنرسل لك رابطًا صالحًا لمدة ساعة.', en: 'Enter your account email and we will send you a link valid for one hour.' },
  'auth.sendResetLink': { ar: 'إرسال رابط التعيين', en: 'Send reset link' },
  'auth.forgotSent': { ar: 'لو الحساب نشط، هتوصلك رسالة فيها رابط التعيين. راجع البريد الوارد والرسائل غير المرغوبة.', en: 'If the account is active, a reset link will arrive. Check your inbox and spam folder.' },
  'auth.resetPassword': { ar: 'تعيين كلمة مرور جديدة', en: 'Set a new password' },
  'auth.passwordResetDone': { ar: 'تم تغيير كلمة المرور. سجّل الدخول بكلمة المرور الجديدة.', en: 'Your password has changed. Sign in with your new password.' },
  'auth.passwordResetInvalid': { ar: 'رابط التعيين غير صالح أو انتهت مدته. اطلب رابطًا جديدًا من صفحة تسجيل الدخول.', en: 'The reset link is invalid or has expired. Request a new one from the sign-in page.' },
  'auth.footer': { ar: 'مساحة العمل الداخلية', en: 'Internal workspace' },
  'auth.signOut': { ar: 'تسجيل الخروج', en: 'Sign out' },
  'auth.changePassword': { ar: 'تغيير كلمة المرور', en: 'Change password' },
  'auth.currentPassword': { ar: 'كلمة المرور الحالية', en: 'Current password' },
  'auth.newPassword': { ar: 'كلمة المرور الجديدة', en: 'New password' },
  'auth.confirmPassword': { ar: 'تأكيد كلمة المرور الجديدة', en: 'Confirm new password' },
  'auth.passwordHint': { ar: '٨ أحرف على الأقل.', en: 'At least 8 characters.' },
  'auth.passwordChanged': { ar: 'تم تغيير كلمة المرور.', en: 'Password changed.' },
  'devices.menu': { ar: 'الأجهزة المسجّل منها', en: 'Signed-in devices' },
  'devices.title': { ar: 'الأجهزة المسجّل منها على حسابك', en: 'Devices signed in to your account' },
  'devices.hint': {
    ar: 'كل متصفح فاتح الحساب ده. اطلع أي جهاز مش عارفه — هيتطلب منه يسجّل دخول تاني. لو حد عارف كلمة المرور، غيّرها كمان.',
    en: 'Every browser this account is open in. Sign out any you do not recognise; it will have to sign in again. If someone knows the password, change it too.',
  },
  'devices.thisDevice': { ar: 'الجهاز ده', en: 'This device' },
  'devices.lastActive': { ar: 'آخر نشاط {when}', en: 'Last active {when}' },
  'devices.signOut': { ar: 'تسجيل خروج', en: 'Sign out' },
  'devices.signOutOthers': { ar: 'اطلع من كل الأجهزة التانية', en: 'Sign out all other devices' },
  'devices.signedOut': { ar: 'تم تسجيل خروج الجهاز.', en: 'That device was signed out.' },
  'devices.othersSignedOut': { ar: 'تم تسجيل خروج {n} جهاز.', en: '{n} devices signed out.' },
  'devices.unknown': { ar: 'جهاز غير معروف', en: 'Unknown device' },
  'auth.passwordMismatch': { ar: 'التأكيد لا يطابق كلمة المرور الجديدة.', en: 'Confirmation does not match.' },
  'auth.passwordTooShort': {
    ar: 'كلمة المرور الجديدة يجب أن تكون ٨ أحرف على الأقل.',
    en: 'New password must be at least 8 characters.',
  },

  /* ── offices · the seating plan ──────────────────────────── */
  'offices.title': { ar: 'المكاتب', en: 'Offices' },
  'offices.subtitle': {
    ar: 'مين قاعد فين، وإيه الوحدات الفاضية في كل مكتب.',
    en: 'Who sits where, and which desks are free in each room.',
  },
  'offices.viewGrid': { ar: 'تخطيطي', en: 'Schematic' },
  'offices.viewPlan': { ar: 'مخطط بالمقاسات', en: 'To scale' },
  'offices.statUnits': { ar: 'إجمالي الوحدات', en: 'Total desks' },
  'offices.statOccupied': { ar: 'مشغولة', en: 'Occupied' },
  'offices.statFree': { ar: 'متاحة', en: 'Available' },
  'offices.statOccupancy': { ar: 'نسبة الإشغال', en: 'Occupancy' },
  'offices.emptiest': {
    ar: 'أكبر فراغ: {room} ({n})',
    en: 'Most empty: {room} ({n})',
  },
  'offices.zoneCounts': {
    ar: '{rooms} غرف · {units} وحدة · {occupied} مشغولة · {free} متاحة',
    en: '{rooms} rooms · {units} desks · {occupied} occupied · {free} available',
  },
  'offices.freeHere': { ar: '{n} متاحة', en: '{n} available' },
  'offices.noDesks': {
    ar: 'غرفة بلا وحدات — لا تدخل حساب الإشغال.',
    en: 'A room with no desks — it stays out of the occupancy figures.',
  },
  'offices.planned': { ar: 'مُخطَّط', en: 'Planned' },
  'offices.metres': { ar: 'متر', en: 'm' },
  'offices.notMeasured': {
    ar: 'الغرفة لسه مش متقاسة — التخطيطي هو المعروض.',
    en: 'This room is not measured yet — showing the schematic.',
  },
  'offices.notPlaced': {
    ar: 'اتحطّت {placed} وحدة من {total} على المخطط.',
    en: '{placed} of {total} desks placed on the plan.',
  },

  'offices.state.occupied': { ar: 'مشغولة', en: 'Occupied' },
  'offices.state.free': { ar: 'متاحة', en: 'Available' },
  'offices.state.reserved': { ar: 'محجوزة لموظف جديد', en: 'Reserved for a new joiner' },
  'offices.state.blocked': { ar: 'غير صالحة للجلوس', en: 'Out of use' },

  'offices.emptyTitle': { ar: 'لسه مفيش مكاتب مسجّلة.', en: 'No rooms recorded yet.' },
  'offices.emptyBody': {
    ar: 'أول ما تتسجّل المكاتب هتلاقيها هنا.',
    en: 'Rooms will appear here once somebody records them.',
  },
  'offices.emptyBodyManage': {
    ar: 'ابدأ بإضافة مكتب وحدّد عدد وحداته.',
    en: 'Start by adding a room and how many desks it holds.',
  },

  'offices.addRoom': { ar: 'إضافة مكتب', en: 'Add a room' },
  'offices.editRoom': { ar: 'تعديل المكتب', en: 'Edit room' },
  'offices.roomName': { ar: 'اسم المكتب', en: 'Room name' },
  'offices.zone': { ar: 'المنطقة', en: 'Zone' },
  'offices.zoneHint': { ar: 'الدور أو المبنى، زي «مكتب 1».', en: 'The floor or building, e.g. "Office 1".' },
  'offices.department': { ar: 'القسم', en: 'Department' },
  'offices.kind': { ar: 'نوع الغرفة', en: 'Room kind' },
  'offices.deskCount': { ar: 'عدد الوحدات', en: 'Desks' },
  'offices.deskCountHint': {
    ar: 'تقدر تزوّد وتقلّل بعدين من داخل المكتب.',
    en: 'You can add or remove desks later from the room itself.',
  },
  'offices.dimensions': { ar: 'مقاسات الغرفة (متر)', en: 'Room size (metres)' },
  'offices.dimensionsHint': {
    ar: 'سيبها فاضية لحد ما الغرفة تتقاس — التخطيطي شغّال من غيرها.',
    en: 'Leave empty until the room is measured — the schematic works without it.',
  },
  'offices.note': { ar: 'ملاحظة', en: 'Note' },
  'offices.noteHint': {
    ar: 'قرار متفق عليه لسه ماتنفذش — مش الحالة الحالية.',
    en: 'A decision agreed but not carried out yet — not the current state.',
  },
  'offices.addDesk': { ar: 'إضافة وحدة', en: 'Add a desk' },
  'offices.removeDesk': { ar: 'حذف الوحدة', en: 'Remove desk' },
  'offices.cannotRemoveSeat': {
    ar: 'في حد قاعد عليها. فضّيها الأول.',
    en: 'Somebody is sitting here. Empty it first.',
  },

  'offices.seatPerson': { ar: 'اقعِد موظفاً', en: 'Seat a colleague' },
  'offices.seatPersonHint': {
    ar: 'الربط بحساب هو اللي يخلّي الاسم يتحدّث لوحده ويمنع تكراره في مكتبين.',
    en: 'Linking an account keeps the name current and stops one person appearing in two rooms.',
  },
  'offices.seatName': { ar: 'أو اكتب اسماً', en: 'Or type a name' },
  'offices.seatNameHint': {
    ar: 'لمن ليس له حساب في المساحة بعد.',
    en: 'For somebody with no workspace account yet.',
  },
  'offices.seatState': { ar: 'حالة الوحدة', en: 'Desk state' },
  'offices.clearSeat': { ar: 'تفضية الوحدة', en: 'Empty this desk' },
  'offices.openProfile': { ar: 'فتح الملف الشخصي', en: 'Open profile' },
  'offices.readOnly': {
    ar: 'العرض متاح للجميع، والتعديل لمن يملك صلاحية المكاتب.',
    en: 'Anyone may read the plan; changing it needs the offices permission.',
  },
  'offices.placeOnPlan': { ar: 'حدّد مكانها على المخطط', en: 'Place on the plan' },
  'offices.movePlacement': { ar: 'غيّر مكانها على المخطط', en: 'Move on the plan' },

  'offices.unlinkedTitle': { ar: '{n} اسم لم يُطابق ملف موظف', en: '{n} names unmatched to an employee profile' },
  'offices.unlinkedBody': {
    ar: 'الأسماء موجودة على مقاعدها، لكن لم نجد لها كود موظف مطابق في مصادر HR.',
    en: 'These names remain on their desks, but no matching employee ID was found in the HR sources.',
  },
  'offices.unlinkedBodyManage': {
    ar: 'الأسماء موجودة على مقاعدها. راجع الاسم أو كود الموظف في قاعدة HR لإكمال ربط البروفايل.',
    en: 'These names remain on their desks. Review the name or employee ID in HR to complete the profile match.',
  },

  'offices.edit': { ar: 'تعديل', en: 'Edit' },
  'offices.editingOn': { ar: 'إنهاء التعديل', en: 'Done editing' },
  'offices.editingHint': {
    ar: 'التعديل مباشر على البطاقات: الاسم والقسم والمقاسات وعدد الوحدات. كل تغيير يُحفظ لوحده.',
    en: 'Edit on the cards themselves: name, department, size and desk count. Each change saves on its own.',
  },
  'offices.departmentUnset': { ar: 'لم يُحدَّد بعد', en: 'Not decided yet' },
  'offices.missing': { ar: 'ناقصة', en: 'missing' },
  'offices.measureRoom': { ar: 'قِس الغرفة', en: 'Measure the room' },
  'offices.deleteRoom': { ar: 'حذف المكتب', en: 'Delete room' },
  'offices.cannotDeleteRoom': {
    ar: 'في ناس قاعدة هنا. انقلهم الأول.',
    en: 'People are still seated here. Move them first.',
  },
  'offices.shape': { ar: 'شكل الغرفة', en: 'Room shape' },
  'offices.shapeHint': {
    ar: 'اختر شكلاً قريباً، وبعدين اسحب الأركان على المخطط لحد ما تطابق الجدران.',
    en: 'Pick the nearest shape, then drag the corners on the plan onto the real walls.',
  },
  'offices.corner': { ar: 'الركن {n}', en: 'Corner {n}' },
  'offices.viewSpace': { ar: 'ثلاثي الأبعاد', en: '3D' },
  'offices.rotate': { ar: 'إدارة المشهد', en: 'Rotate the view' },
  'offices.spaceHint': {
    ar: 'المشهد للعرض فقط — للسحب والتوزيع ارجع لعرض المقاسات.',
    en: 'The 3D view is for looking; go back to the scaled view to drag desks.',
  },
  'offices.dragHint': {
    ar: 'اسحب أي وحدة لمكانها في الغرفة. وفي وضع التعديل تقدر تسحب أركان الغرفة نفسها.',
    en: 'Drag a desk to where it sits. In edit mode the room\u2019s own corners drag too.',
  },
  'offices.openQuestion': { ar: 'سؤال لم يُجَب بعد', en: 'Unanswered question' },
  'offices.markAnswered': { ar: 'تم الرد', en: 'Answered' },

  'offices.mySeat': { ar: 'مكانك', en: 'Where you sit' },
  'offices.mySeatNone': { ar: 'لسه مفيش وحدة مسجّلة باسمك.', en: 'No desk is recorded for you yet.' },
  'offices.openPlan': { ar: 'فتح المخطط', en: 'Open the plan' },

  /* ── shell ───────────────────────────────────────────────── */
  'shell.apps': { ar: 'التطبيقات', en: 'Apps' },
  'shell.allApps': { ar: 'جميع التطبيقات', en: 'All apps' },
  'shell.searchPlaceholder': { ar: 'ابحث في المساحة كاملة…', en: 'Search the whole workspace…' },
  'shell.notifications': { ar: 'الإشعارات', en: 'Notifications' },
  'shell.notificationsWithCount': { ar: 'الإشعارات ({n} جديدة)', en: 'Notifications ({n} new)' },
  'shell.markAllRead': { ar: 'تعليم الكل كمقروء', en: 'Mark all as read' },
  'shell.noNotifications': { ar: 'لا توجد إشعارات حالياً.', en: 'No notifications right now.' },
  'shell.openNotification': { ar: 'فتح المهمة', en: 'Open task' },
  'shell.account': { ar: 'حسابي', en: 'My account' },
  'shell.workspaceSettings': { ar: 'إعدادات المساحة', en: 'Workspace settings' },
  'shell.assistant': { ar: 'Qodo AI', en: 'Qodo AI' },
  'shell.team': { ar: 'الفريق', en: 'Team' },
  'shell.homeShort': { ar: 'الرئيسية', en: 'Home' },
  'shell.focusMode': { ar: 'ملء الشاشة للتطبيق', en: 'Give the app the full screen' },
  'shell.showBar': { ar: 'إظهار الشريط', en: 'Show the bar' },
  'shell.noAppsForYou': { ar: 'لا توجد تطبيقات متاحة لحسابك.', en: 'No apps are available to your account.' },
  'shell.language': { ar: 'اللغة', en: 'Language' },
  // Deliberately "this device": a push subscription belongs to one browser on
  // one machine, so enabling it on the laptop does nothing for the phone. The
  // old wording said "phone" and left desktop users assuming it wasn't for them.
  'shell.enableNotifications': {
    ar: 'تفعيل الإشعارات على هذا الجهاز',
    en: 'Enable notifications on this device',
  },
  'shell.enableNotificationsHint': {
    ar: 'استقبل تنبيهات تسليم المهام حتى عندما تكون المساحة مغلقة.',
    en: 'Get task delivery alerts even while the workspace is closed.',
  },
  'shell.notificationsEnabled': {
    ar: 'الإشعارات مفعّلة على هذا الجهاز',
    en: 'Notifications on for this device',
  },
  'shell.notificationsNoKeys': {
    ar: 'الإشعارات الفورية متوقفة: مفاتيح VAPID غير مضبوطة على الخادم.',
    en: 'Push is off: the server has no VAPID keys set.',
  },
  'shell.testNotification': { ar: 'إرسال إشعار تجريبي', en: 'Send a test notification' },
  'push.testSent': { ar: 'أُرسل الإشعار — تحقّق من جهازك.', en: 'Sent — check your device.' },
  'push.testFailed': { ar: 'تعذّر إرسال الإشعار التجريبي.', en: 'Could not send the test notification.' },

  /* ── search ──────────────────────────────────────────────── */
  'search.placeholder': { ar: 'ابحث عن تطبيق أو مهمة أو شخص…', en: 'Search for an app, task or person…' },
  'search.empty': {
    ar: 'اكتب أي شيء — اسم تطبيق أو عنوان مهمة أو اسم موظف.',
    en: 'Type anything — an app name, a task title, or a colleague.',
  },
  'search.noResults': { ar: 'لا توجد نتائج لـ «{q}».', en: 'No results for “{q}”.' },
  'search.navigate': { ar: 'تنقّل', en: 'Navigate' },
  'search.open': { ar: 'فتح', en: 'Open' },
  'search.typeApp': { ar: 'تطبيق', en: 'App' },
  'search.typeTask': { ar: 'مهمة', en: 'Task' },
  'search.typeUser': { ar: 'موظف', en: 'Person' },
  'search.typeOffice': { ar: 'مكتب', en: 'Room' },
  'search.typeSeat': { ar: 'وحدة', en: 'Desk' },
  'search.typeProject': { ar: 'مشروع', en: 'Project' },
  'search.typeIssue': { ar: 'مشكلة', en: 'Issue' },
  'search.typeDocument': { ar: 'مستند', en: 'Document' },

  /* ── launcher ────────────────────────────────────────────── */
  'launcher.goodMorning': { ar: 'صباح الخير', en: 'Good morning' },
  'launcher.goodEvening': { ar: 'مساء الخير', en: 'Good evening' },
  'launcher.externalApp': { ar: 'يفتح تطبيقاً خارجياً', en: 'Opens an external app' },
  'launcher.myWork': { ar: 'أعمالي', en: 'My work' },
  'launcher.wholeBoard': { ar: 'اللوحة كاملة', en: 'Full board' },
  'launcher.noOpenTasks': { ar: 'لا توجد مهام مفتوحة عليك', en: 'No open tasks assigned to you' },
  'launcher.noOpenTasksBody': {
    ar: 'عند إسناد مهمة إليك ستظهر هنا، وسيصلك إشعار بها.',
    en: 'When a task is assigned to you it shows up here, and you get a notification.',
  },
  'launcher.statOpen': { ar: 'مفتوحة', en: 'Open' },
  'launcher.statOverdue': { ar: 'متأخرة', en: 'Overdue' },
  'launcher.statDoneWeek': { ar: 'أُنجزت هذا الأسبوع', en: 'Done this week' },
  'launcher.statReview': { ar: 'بانتظار مراجعتك', en: 'Awaiting your review' },
  'launcher.statUnread': { ar: 'إشعارات جديدة', en: 'New notifications' },
  'launcher.statDueToday': { ar: 'تستحق اليوم', en: 'Due today' },
  'launcher.kicker': { ar: 'مساحة عمل إنجوسوفت', en: 'Engosoft Workspace' },
  'launcher.live': { ar: 'مباشر', en: 'Live' },
  'launcher.appsTitle': { ar: 'تطبيقاتك', en: 'Your apps' },
  'launcher.appsSubtitle': {
    ar: '{n} تطبيق متاح لحسابك — كل أنظمة الشركة من مكان واحد.',
    en: '{n} apps on your account — every company system in one place.',
  },
  'launcher.filterApps': { ar: 'فلترة التطبيقات…', en: 'Filter apps…' },
  'launcher.noAppMatch': { ar: 'لا يوجد تطبيق بهذا الاسم.', en: 'No app matches that name.' },
  'launcher.groupAll': { ar: 'الكل', en: 'All' },
  'launcher.group.workspace': { ar: 'مساحة العمل', en: 'Workspace' },
  'launcher.group.operations': { ar: 'العمليات والتحليلات', en: 'Operations & analytics' },
  'launcher.group.admin': { ar: 'الإدارة', en: 'Administration' },
  'launcher.internal': { ar: 'داخل المساحة', en: 'In workspace' },
  'launcher.external': { ar: 'تطبيق خارجي', en: 'External app' },
  'launcher.open': { ar: 'فتح', en: 'Open' },
  'launcher.doneWeekChip': { ar: 'أنجزت {n} هذا الأسبوع', en: '{n} done this week' },
  'launcher.noAppsTitle': { ar: 'لا توجد تطبيقات متاحة لحسابك', en: 'No apps available to your account' },
  'launcher.noAppsBody': {
    ar: 'مدير النظام هو من يحدد التطبيقات التي يمكنك فتحها. تواصل معه لإضافة ما تحتاجه.',
    en: 'An administrator decides which apps you can open. Ask them to add what you need.',
  },

  /* ── app frame ───────────────────────────────────────────── */
  'frame.opening': { ar: 'جارٍ فتح {app}…', en: 'Opening {app}…' },
  'frame.slow': { ar: 'يستغرق وقتاً — افتحه في تبويب', en: 'Taking a while — open it in a tab' },
  'frame.blockedTitle': { ar: '{app} لا يسمح بالفتح داخل إطار', en: '{app} does not allow embedding' },
  'frame.blockedBody': {
    ar: 'هذا التطبيق يرفض العرض داخل موقع آخر — وهو إعداد أمان من جانبه هو، وليس خللاً في المساحة. افتحه في تبويب جديد، وسيظل متاحاً في شريط التطبيقات بالأعلى.',
    en: 'This app refuses to be displayed inside another site — a security setting on its side, not a fault in the workspace. Open it in a new tab; it stays in the app bar above.',
  },
  'frame.blockedFix': {
    ar: 'لتشغيله داخل المساحة، يجب أن يسمح التطبيق نفسه بذلك — الطريقة مشروحة في docs/EMBEDDING.md.',
    en: 'To run it inside the workspace the app itself must allow it — see docs/EMBEDDING.md.',
  },
  'frame.notFound': { ar: 'هذا التطبيق غير موجود', en: 'This app does not exist' },
  'frame.notFoundBody': {
    ar: 'ربما أُزيل، أو ليست لديك صلاحية فتحه.',
    en: 'It may have been removed, or you do not have permission to open it.',
  },
  'frame.repo': { ar: 'الشيفرة على GitHub', en: 'Source on GitHub' },
  'frame.live': { ar: 'يعمل داخل مساحة العمل', en: 'Running inside the workspace' },
  'frame.loading': { ar: 'جارٍ التحميل…', en: 'Loading…' },
  'frame.ownTab': { ar: 'يُفتح في تبويب منفصل', en: 'Opens in its own tab' },

  /* ── tasks ───────────────────────────────────────────────── */
  'tasks.title': { ar: 'المهام', en: 'Tasks' },
  'tasks.teamBoard': { ar: 'لوحة الفريق كاملة', en: 'The whole team’s board' },
  'tasks.myBoard': { ar: 'المهام المُسندة إليك أو التي أنشأتها', en: 'Tasks assigned to you or created by you' },
  'tasks.new': { ar: 'مهمة جديدة', en: 'New task' },
  'tasks.newIn': { ar: 'مهمة جديدة في {stage}', en: 'New task in {stage}' },
  'tasks.table': { ar: 'الجدول', en: 'Table' },
  'tasks.board': { ar: 'البورد', en: 'Board' },
  'tasks.overview': { ar: 'الأداء', en: 'Performance' },
  'tasks.hrOperations': { ar: 'تشغيل HR', en: 'HR operations' },
  'tasks.export': { ar: 'تصدير للشيت', en: 'Export sheet' },
  'tasks.mine': { ar: 'مهامي', en: 'Mine' },
  'tasks.searchPlaceholder': { ar: 'ابحث في المهام…', en: 'Search tasks…' },
  'tasks.allPeople': { ar: 'جميع الموظفين', en: 'Everyone' },
  'tasks.allDepartments': { ar: 'جميع الأقسام', en: 'All departments' },
  'tasks.emptyColumn': { ar: 'لا شيء هنا', en: 'Nothing here' },
  'tasks.donePeriod': { ar: 'الشهر', en: 'Month' },
  'tasks.openElsewhere': {
    ar: 'مهام مفتوحة في شهور تانية: {count} — اعرض كل السجل',
    en: '{count} open tasks dated in other months — show all history',
  },
  'tasks.doneAll': { ar: 'كل السجل', en: 'All history' },
  'tasks.doneThisMonth': { ar: 'الشهر الحالي', en: 'This month' },
  'tasks.donePrevMonth': { ar: 'الشهر السابق', en: 'Previous month' },
  'tasks.doneNextMonth': { ar: 'الشهر التالي', en: 'Next month' },
  'tasks.completedOn': { ar: 'اتقفلت {date}', en: 'Completed {date}' },
  'tasks.completedMissing': { ar: 'تاريخ الإنجاز غير مسجّل', en: 'No completion date' },
  'tasks.undatedDone': {
    ar: '{count} منجزة بدون تاريخ إنجاز — تظهر في «كل السجل»',
    en: '{count} finished without a completion date — shown under All history',
  },
  'tasks.dragHandle': { ar: 'اسحب لتغيير مكان المهمة', en: 'Drag to move this task' },
  'tasks.noMatch': { ar: 'لا توجد مهام مطابقة', en: 'No matching tasks' },
  'tasks.noMatchSearch': { ar: 'جرّب كلمة بحث أخرى أو أزل عوامل التصفية.', en: 'Try another search term or clear the filters.' },
  'tasks.noMatchEmpty': { ar: 'ابدأ بإضافة أول مهمة للفريق.', en: 'Start by adding the team’s first task.' },
  'tasks.noPermission': { ar: 'ليست لديك صلاحية على المهام', en: 'You do not have access to tasks' },
  'tasks.noPermissionBody': { ar: 'تواصل مع مدير النظام إذا كنت بحاجة لرؤية اللوحة.', en: 'Ask an administrator if you need board access.' },
  'tasks.detail': { ar: 'تفاصيل المهمة', en: 'Task details' },
  'tasks.titleField': { ar: 'العنوان', en: 'Title' },
  'tasks.taskDate': { ar: 'التاريخ', en: 'Date' },
  'tasks.titlePlaceholder': { ar: 'مثال: مراجعة تقرير مبيعات أكتوبر', en: 'e.g. Review the October sales report' },
  'tasks.descField': { ar: 'التفاصيل', en: 'Details' },
  'tasks.descPlaceholder': { ar: 'أي تفاصيل تساعد من سينفّذ المهمة…', en: 'Anything that helps whoever picks this up…' },
  'tasks.objective': { ar: 'الهدف', en: 'Objective' },
  'tasks.objectivePlaceholder': {
    ar: 'ما النتيجة التي نريد الوصول إليها؟',
    en: 'What outcome should this work achieve?',
  },
  'tasks.definitionOfDone': { ar: 'تعريف الإنجاز', en: 'Definition of done' },
  'tasks.definitionOfDonePlaceholder': {
    ar: 'اكتب شروطًا واضحة يمكن للمراجع التحقق منها…',
    en: 'Write clear conditions the reviewer can verify…',
  },
  'tasks.department': { ar: 'القسم', en: 'Department' },
  'tasks.team': { ar: 'الفريق', en: 'Team' },
  'tasks.subteam': { ar: 'الفريق الفرعي', en: 'Sub-team' },
  'tasks.noSubteam': { ar: 'بدون فريق فرعي', en: 'No sub-team' },
  'tasks.departmentHint': { ar: 'القسم يحدد مراحل اللوحة المتاحة لهذه المهمة.', en: 'The department decides which board stages this task can move through.' },
  'tasks.stage': { ar: 'المرحلة', en: 'Stage' },
  'tasks.priority': { ar: 'الأولوية', en: 'Priority' },
  'tasks.effortPoints': { ar: 'نقاط الجهد', en: 'Effort points' },
  'tasks.progress': { ar: 'نسبة التقدم', en: 'Progress' },
  'tasks.assignee': { ar: 'المسؤول', en: 'Assignee' },
  'tasks.unassigned': { ar: 'غير مُسندة', en: 'Unassigned' },
  'tasks.dueDate': { ar: 'تاريخ التسليم', en: 'Due date' },
  'tasks.notes': { ar: 'الملاحظات', en: 'Notes' },
  'tasks.notesPlaceholder': {
    ar: 'ملاحظات مختصرة تظهر في جدول المهام…',
    en: 'Short notes shown in the task table…',
  },
  'tasks.score': { ar: 'التقييم', en: 'Score' },
  'tasks.notScored': { ar: 'لم تُقيّم', en: 'Not scored' },
  'tasks.deliverables': { ar: 'التسليم', en: 'Delivery' },
  'tasks.newHint': {
    ar: 'المهمة تُسند لشخص واحد ويصله إشعار ليقبلها أو يطلب تعديل الإسناد. التقييم يأتي لاحقاً — بعد أن يسلّم عمله وتراجعه.',
    en: 'A task goes to one person, who can accept or request an assignment change. The score comes later — after delivery and review.',
  },
  'tasks.personalTrainingHint': {
    ar: 'المهمة هتتسجل باسمك. لما تسلّمها، مديرك المباشر هيوصله إشعار للمراجعة.',
    en: 'This task is assigned to you. Your direct manager is notified when you submit it.',
  },
  'tasks.personalTrainingBoard': {
    ar: 'مهامك الشخصية في قسم الـ E-Learning.',
    en: 'Your tasks in the E-Learning department.',
  },
  'tasks.personalTrainingEmpty': {
    ar: 'أضف أول مهمة لنفسك.',
    en: 'Add your first task.',
  },
  'tasks.comments': { ar: 'التعليقات', en: 'Comments' },
  'tasks.noComments': { ar: 'لا توجد تعليقات بعد.', en: 'No comments yet.' },
  'tasks.commentPlaceholder': { ar: 'اكتب تعليقاً…', en: 'Write a comment…' },
  'tasks.added': { ar: 'تمت إضافة المهمة.', en: 'Task added.' },
  'tasks.updated': { ar: 'تم تحديث المهمة.', en: 'Task updated.' },
  'tasks.archive': { ar: 'أرشفة', en: 'Archive' },
  'tasks.restore': { ar: 'استرجاع للبورد', en: 'Restore to board' },
  'tasks.restored': { ar: 'رجعت المهمة للبورد.', en: 'Task restored to the board.' },
  'tasks.archivedReadOnly': {
    ar: 'المهمة مؤرشفة — تُقرأ فقط، ولا يمكن تعديلها أو التعليق عليها أو تسليمها.',
    en: 'This task is archived — read-only. It cannot be edited, commented on or handed in.',
  },
  'tasks.archived': { ar: 'تمت أرشفة المهمة وسجلها محفوظ.', en: 'Task archived — its record is kept.' },
  // Says what actually happens, because the old wording ("cannot be undone")
  // described a permanent delete that employees never had any business doing.
  'tasks.confirmArchive': {
    ar: 'أرشفة «{title}»؟ سترفع من اللوحة ويبقى سجلها كاملاً.',
    en: 'Archive “{title}”? It leaves the board and its full record is kept.',
  },
  'tasks.titleRequired': { ar: 'اكتب عنوان المهمة.', en: 'Enter a task title.' },
  'tasks.dueToday': { ar: 'اليوم', en: 'Today' },
  'tasks.dueTomorrow': { ar: 'غداً', en: 'Tomorrow' },
  // Arabic counts three ways, not two: يوم / يومين / ٣-١٠ أيام. Skipping the
  // dual reads as broken Arabic ("خلال 2 أيام"), so each has its own string.
  'tasks.overdueOne': { ar: 'متأخرة يوماً', en: '1 day late' },
  'tasks.overdueTwo': { ar: 'متأخرة يومين', en: '2 days late' },
  'tasks.overdueMany': { ar: 'متأخرة {n} أيام', en: '{n} days late' },
  'tasks.dueInTwo': { ar: 'خلال يومين', en: 'In 2 days' },
  'tasks.dueInDays': { ar: 'خلال {n} أيام', en: 'In {n} days' },

  /* ── HR operations command centre ───────────────────────── */
  'hrOps.eyebrow': { ar: 'لوحة التشغيل اليومية', en: 'Daily operations board' },
  'hrOps.title': { ar: 'مركز تشغيل الموارد البشرية', en: 'HR operations command centre' },
  'hrOps.subtitle': {
    ar: 'كل الالتزامات الدورية في مكان واحد: من الاستحقاق والمسؤول إلى دليل الإنجاز والمراجعة.',
    en: 'Every recurring obligation in one place, from due date and owner to evidence and review.',
  },
  'hrOps.basePlan': { ar: 'مهام الخطة الأساسية', en: 'Base plan tasks' },
  'hrOps.dueToday': { ar: 'مستحقة اليوم', en: 'Due today' },
  'hrOps.overdue': { ar: 'متأخرة', en: 'Overdue' },
  'hrOps.inProgress': { ar: 'قيد التنفيذ', en: 'In progress' },
  'hrOps.awaitingReview': { ar: 'بانتظار المراجعة', en: 'Awaiting review' },
  'hrOps.catalogue': { ar: 'خطة العمل الدورية', en: 'Recurring work plan' },
  'hrOps.catalogueHint': {
    ar: 'اختر قالباً لفتح مهمة فعلية داخل دورة الإسناد والتسليم الحالية.',
    en: 'Choose a template to create a live task in the existing assignment and delivery flow.',
  },
  'hrOps.matches': { ar: '{n} مهمة', en: '{n} tasks' },
  'hrOps.search': { ar: 'ابحث في الخطة…', en: 'Search the plan…' },
  'hrOps.allTracks': { ar: 'كل مسارات HR', en: 'All HR tracks' },
  'hrOps.allCadences': { ar: 'كل الدوريات', en: 'All cadences' },
  'hrOps.deadline': { ar: 'الموعد', en: 'Deadline' },
  'hrOps.proof': { ar: 'دليل الإنجاز', en: 'Evidence' },
  'hrOps.create': { ar: 'حوّلها لمهمة', en: 'Create task' },
  'hrOps.noTemplates': { ar: 'لا توجد مهام تطابق الفلاتر الحالية.', en: 'No templates match these filters.' },
  'hrOps.liveWork': { ar: 'العمل الجاري', en: 'Live work' },
  'hrOps.liveWorkHint': { ar: 'الأقرب في الاستحقاق أولاً', en: 'Nearest due date first' },
  'hrOps.noDeadline': { ar: 'بدون موعد محدد', en: 'No due date' },
  'hrOps.noLiveWork': { ar: 'لا توجد مهام HR مفتوحة حالياً', en: 'No open HR tasks right now' },
  'hrOps.planMix': { ar: 'توزيع الخطة', en: 'Plan mix' },
  'hrOps.automationTitle': { ar: 'التشغيل التلقائي', en: 'Automatic operation' },
  'hrOps.automationBody': {
    ar: 'يُنشئ المستحق في نافذته مرة واحدة فقط، وينبّه المسؤول المختار.',
    en: 'Creates each due occurrence once and notifies its selected owner.',
  },
  'hrOps.automatic': { ar: 'تلقائي', en: 'Automatic' },
  'hrOps.notAutomated': { ar: 'غير مفعّل', en: 'Not enabled' },
  'hrOps.eventDriven': { ar: 'حسب حدث', en: 'Event-driven' },
  'hrOps.runDue': { ar: 'شغّل المستحق', en: 'Run due work' },
  'hrOps.configure': { ar: 'الإعداد', en: 'Configure' },
  'hrOps.settingsTitle': { ar: 'إعداد تشغيل مهام HR الدورية', en: 'Configure recurring HR tasks' },
  'hrOps.saveAutomation': { ar: 'حفظ وتشغيل', en: 'Save and activate' },
  'hrOps.safeAutomation': { ar: 'تشغيل آمن بدون ازدواج', en: 'Safe, duplicate-free automation' },
  'hrOps.safeAutomationBody': {
    ar: 'فعّل فقط المهام التي تريدها واختر مسؤولاً لكل واحدة. المهام المرتبطة بحدث فعلي لا يولدها الوقت وتظل متاحة من الكتالوج.',
    en: 'Enable only the work you need and assign an owner. Event-driven tasks remain available from the catalogue and are never invented by the clock.',
  },
  'hrOps.taskOwner': { ar: 'المسؤول الفعلي', en: 'Task owner' },
  'hrOps.chooseOwner': { ar: 'اختر موظف HR', en: 'Choose an HR employee' },
  'hrOps.ownerRequired': { ar: 'اختر مسؤولاً لكل مهمة مفعّلة قبل الحفظ.', en: 'Choose an owner for every enabled task before saving.' },
  'hrOps.automationSaved': { ar: 'تم حفظ إعدادات التشغيل التلقائي.', en: 'Automation settings saved.' },
  'hrOps.generatedCount': { ar: 'تم إنشاء {n} مهمة مستحقة.', en: '{n} due task(s) created.' },
  'hrOps.nothingDue': { ar: 'لا توجد مهام جديدة مستحقة الآن؛ الموجود لم يتكرر.', en: 'Nothing new is due now; existing work was not duplicated.' },

  /* ── durations ───────────────────────────────────────────────
     A number about time has to name the clock it came from. These
     read as sentences rather than bare counts for that reason: a
     card that says "١١ يوم" gets read as somebody being late, and
     more often than not those eleven days were a manager's. */
  'count.underDay': { ar: 'أقل من يوم', en: 'under a day' },
  'count.dayOne': { ar: 'يوم', en: '1 day' },
  'count.dayTwo': { ar: 'يومين', en: '2 days' },
  'count.dayMany': { ar: '{n} أيام', en: '{n} days' },
  // Frozen at the hand-in: a finished task's delay stops growing, because the
  // delivery it describes already happened and cannot get later.
  'timing.deliveredLate': { ar: 'سُلّمت متأخرة {d}', en: 'Delivered {d} late' },
  'timing.deliveredOnTime': { ar: 'سُلّمت في الميعاد', en: 'Delivered on time' },
  'timing.took': { ar: 'أُنجزت في {d}', en: 'Took {d}' },
  'timing.inReview': { ar: 'عند المراجعة {d}', en: '{d} in review' },
  'timing.inProgressFor': { ar: 'قيد العمل منذ {d}', en: 'In progress {d}' },
  'timing.notStartedFor': { ar: 'لم تبدأ منذ {d}', en: 'Not started for {d}' },
  'timing.heading': { ar: 'الوقت المستغرق', en: 'Time taken' },
  'timing.waitRow': { ar: 'قبل البدء', en: 'Before start' },
  'timing.workRow': { ar: 'وقت التنفيذ', en: 'Hands-on' },
  'timing.turnaroundRow': { ar: 'من الاستلام للتسليم', en: 'Receipt to delivery' },
  'timing.reviewRow': { ar: 'عند المراجعة', en: 'In review' },
  'timing.deadlineRow': { ar: 'مقابل الموعد', en: 'Against deadline' },
  'timing.lateBy': { ar: 'متأخرة {d}', en: '{d} late' },
  'timing.earlyBy': { ar: 'قبل الموعد بـ{d}', en: '{d} early' },
  'timing.onTheDay': { ar: 'في يوم الموعد', en: 'On the day' },
  'timing.noDueDate': { ar: 'بدون موعد تسليم', en: 'No deadline set' },
  // Not "zero days of work" — no record that work ever started. An absent
  // measurement and a fast one are different facts.
  'timing.noStart': { ar: 'البدء غير مسجّل', en: 'Start not recorded' },
  'timing.firstDeliveryRow': { ar: 'أول تسليم', en: 'First delivery' },
  'timing.stillRunning': { ar: 'حتى الآن', en: 'so far' },
  /* ── the task lifecycle ──────────────────────────────────────
     assign → deliver → review → approve. The four states, the
     buttons that move between them, and the two panels the gates
     open. */
  'flow.assigned': { ar: 'مُسندة', en: 'Assigned' },
  'flow.working': { ar: 'قيد التنفيذ', en: 'In progress' },
  'flow.submitted': { ar: 'بانتظار المراجعة', en: 'In review' },
  'flow.approved': { ar: 'منجزة', en: 'Done' },
  'flow.signedOff': { ar: 'قيد الموافقة', en: 'Pending approval' },

  'assignment.title': { ar: 'مطلوب ردك على الإسناد', en: 'Respond to this assignment' },
  'assignment.hint': {
    ar: 'راجع المطلوب والموعد، ثم اقبل المهمة أو أرسل طلبًا واضحًا للمدير قبل بدء التنفيذ.',
    en: 'Review the brief and deadline, then accept or send a clear request before starting work.',
  },
  'assignment.awaiting': { ar: 'بانتظار رد الموظف على الإسناد', en: 'Waiting for the assignee’s response' },
  'assignment.accept': { ar: 'قبول المهمة', en: 'Accept task' },
  'assignment.accepted': { ar: 'تم قبول المهمة ويمكنك بدء العمل.', en: 'Assignment accepted; you can start work.' },
  'assignment.decline': { ar: 'رفض', en: 'Decline' },
  'assignment.clarify': { ar: 'طلب توضيح', en: 'Request clarification' },
  'assignment.proposeDate': { ar: 'اقتراح موعد', en: 'Propose due date' },
  'assignment.reassign': { ar: 'طلب إعادة إسناد', en: 'Request reassignment' },
  'assignment.reason': { ar: 'السبب أو الملاحظة', en: 'Reason or note' },
  'assignment.reasonPlaceholder': {
    ar: 'اكتب للمدير ما يحتاج أن يعرفه لاتخاذ الإجراء التالي…',
    en: 'Tell the manager what they need to know for the next action…',
  },
  'assignment.reasonRequired': { ar: 'اكتب السبب أولًا.', en: 'Write a reason first.' },
  'assignment.responseHint': {
    ar: 'سيُحفظ ردك في سجل الإسناد ويصل إلى منشئ المهمة.',
    en: 'Your response is saved in the assignment history and sent to the task creator.',
  },
  'assignment.sent': { ar: 'تم إرسال ردك وتسجيله.', en: 'Your response was sent and recorded.' },
  'assignment.assignedOn': { ar: 'أُسندت', en: 'Assigned' },
  'assignment.acceptedOn': { ar: 'قُبلت', en: 'Accepted' },
  'assignment.declinedOn': { ar: 'رُفضت', en: 'Declined' },
  'assignment.decline.title': { ar: 'رفض الإسناد', en: 'Decline assignment' },
  'assignment.request_clarification.title': { ar: 'طلب توضيح', en: 'Request clarification' },
  'assignment.propose_due_date.title': { ar: 'اقتراح موعد تسليم جديد', en: 'Propose a new due date' },
  'assignment.request_reassignment.title': { ar: 'طلب إعادة إسناد', en: 'Request reassignment' },

  'flow.start': { ar: 'ابدأ العمل', en: 'Start work' },
  'flow.submit': { ar: 'تسليم للمراجعة', en: 'Submit for review' },
  'flow.resubmit': { ar: 'إعادة التسليم', en: 'Resubmit' },
  // Both buttons name the column the card lands in, so a reviewer reads the
  // choice as "where does this go" rather than as two words for a verdict.
  'flow.approve': { ar: 'اعتماد ← منجزة', en: 'Approve → Done' },
  'flow.requestChanges': { ar: 'إرجاع ← إعادة عمل', en: 'Send back → Rework' },
  'flow.reopen': { ar: 'إعادة فتح المهمة', en: 'Reopen task' },
  'flow.sendToRework': { ar: 'رجّعها إعادة عمل', en: 'Send back for rework' },
  'flow.resetPending': { ar: 'إرجاع إلى Pending', en: 'Return to Pending' },
  'profile.workload': { ar: 'الشغل', en: 'Workload' },
  'profile.workloadHint': { ar: 'خلص كام وفاضل كام', en: 'How much is done and how much is left' },
  'profile.speed': { ar: 'بتخلص في قد إيه', en: 'How long a task takes' },
  'profile.speedHint': { ar: 'من أول ما تبدأ لحد ما تقفل', en: 'From picking it up to closing it' },
  'profile.daysTypical': { ar: 'يوم في المتوسط المعتاد', en: 'days, typically' },
  'profile.fastest': { ar: 'أسرع مهمة', en: 'Fastest' },
  'profile.average': { ar: 'المتوسط', en: 'Average' },
  'profile.slowest': { ar: 'أبطأ مهمة', en: 'Slowest' },
  'profile.day': { ar: 'يوم', en: 'd' },
  'profile.timedFrom': { ar: 'محسوبة من {n} مهمة مقفولة', en: 'From {n} closed tasks' },
  'profile.noTiming': {
    ar: 'لسه مفيش مهمة اتقفلت عشان نقيس بيها.',
    en: 'Nothing closed yet to measure.',
  },
  'profile.quality': { ar: 'الجودة', en: 'Quality' },
  'profile.qualityHint': {
    ar: 'في الميعاد، ومن أول مرة، ونسبة الإنجاز',
    en: 'On time, first pass, and completion',
  },
  'profile.completionRate': { ar: 'نسبة الإنجاز', en: 'Completion' },
  'profile.overdueNote': { ar: '{n} منهم عدّى ميعاده', en: '{n} of them are past due' },
  'flow.publish': { ar: 'نقل إلى منجزة', en: 'Mark as done' },
  'tasks.assignees': { ar: 'المسؤولون', en: 'Assigned to' },
  'tasks.sharedHint': {
    ar: 'مهمة مشتركة — أي واحد فيهم يقدر يسلّمها، والتقييم بيتسجّل للكل.',
    en: 'Shared task — any of them can hand it in, and the score goes on every record.',
  },
  'tasks.sharedSplitHint': {
    ar: 'مهمة مشتركة — أي واحد فيهم يقدر يسلّمها، والـKPI بتاعها بيتقسم عليهم بالنسب اللي تحت.',
    en: 'Shared task — any of them can hand it in, and its KPI is divided between them as set below.',
  },
  'tasks.split.title': { ar: 'تقسيم الـKPI', en: 'KPI split' },
  'tasks.split.equal': { ar: 'قسّم بالتساوي', en: 'Split equally' },
  'tasks.split.shareOf': { ar: 'نسبة {name}', en: '{name}’s share' },
  'tasks.split.explain': {
    ar: 'كل واحد بياخد نسبته من نقاط المهمة ووزنها في متوسط تقييمه. التقييم نفسه واحد للكل.',
    en: 'Each person is credited their share of the task’s points and of its weight in their average. The score itself is the same for all.',
  },
  'tasks.split.total': {
    ar: 'المجموع {n}% — لازم يبقى 100% بالظبط.',
    en: 'Total is {n}% — it has to be exactly 100%.',
  },
  'tasks.split.invalid': {
    ar: 'نسبة كل شخص لازم تكون رقم صحيح من 1 لـ 99.',
    en: 'Each share has to be a whole number from 1 to 99.',
  },
  'tasks.split.locked': {
    ar: 'المهمة اتقيّمت، فالتقسيم اتقفل. رجّعها للتعديل لو محتاج تغيّره.',
    en: 'The task is scored, so the split is locked. Send it back for rework to change it.',
  },
  'tasks.split.legacy': {
    ar: 'المهمة دي اتعملت قبل التقسيم، فكل واحد واخدها كاملة. عدّل النسب واحفظ عشان تتقسم.',
    en: 'This task predates splitting, so each owner is credited in full. Edit the shares and save to split it.',
  },
  'tasks.split.chip': { ar: 'KPI مقسوم', en: 'Split KPI' },
  'performance.earnedPoints': { ar: 'النقاط المكتسبة', en: 'Earned points' },
  'performance.earnedPointsHint': {
    ar: 'نقاط الجهد × التقييم × نسبة الشخص في المهمة',
    en: 'Effort points × score × the person’s share',
  },
  'performance.creditedTasks': { ar: 'منجز بالنسبة', en: 'Credited done' },
  'tasks.noAssignees': { ar: 'مفيش حد تقدر تسنده هنا.', en: 'Nobody here you can assign.' },
  'flow.confirmReopen': { ar: 'إعادة فتح «{title}»؟ سيرجع للموظف من جديد.', en: 'Reopen “{title}”? It goes back to the assignee.' },
  'flow.confirmResetPending': {
    ar: 'إرجاع «{title}» إلى Pending؟ سيتم إلغاء حالة التسليم والمراجعة والموافقة والتقييم الحالية.',
    en: 'Return “{title}” to Pending? Its current submission, review, approval and score state will be cleared.',
  },
  'flow.confirmOverride': {
    ar: 'نقل «{title}» إلى «{stage}» بتجاوز مسار الاعتماد؟ ستُضبط حالة المهمة على المرحلة الجديدة ويُلغى تقييمها الحالي، ويُسجَّل النقل باسمك.',
    en: 'Move “{title}” to “{stage}”, bypassing the workflow? The task’s record is realigned to the new stage, any current score is cleared, and the move is logged under your name.',
  },
  'flow.moved.toast': {
    ar: 'تم نقل المهمة إلى «{stage}».',
    en: 'Task moved to “{stage}”.',
  },
  'flow.moveStage': { ar: 'نقل إلى مرحلة', en: 'Move to stage' },
  'flow.moveStagePick': { ar: 'اختر المرحلة', en: 'Pick a stage' },
  'flow.moveStageGo': { ar: 'انقل', en: 'Move' },
  'flow.moveStageHint': {
    ar: 'نقل بصلاحية خاصة يتجاوز مسار الاعتماد: ستُضبط حالة المهمة على المرحلة الجديدة ويُلغى تقييمها الحالي، ويُسجَّل النقل باسمك.',
    en: 'An override move bypasses the workflow: the task’s record is realigned to the new stage, any current score is cleared, and the move is logged under your name.',
  },
  'flow.moveCloseTitle': { ar: 'إغلاق المهمة والتقييم', en: 'Close the task & score it' },
  'flow.moveCloseHint': {
    ar: 'النقل إلى عمود منجزة يُغلق المهمة، والمهمة لا تُغلق بلا تقييم — الدرجة ستُسجَّل باسمك مع خصم إعادة العمل إن وُجد.',
    en: 'Moving into a done column closes the task, and nothing closes a task without a score — it is recorded under your name, with any rework deduction applied.',
  },
  'flow.moveClose': { ar: 'نقل إلى «{stage}» واعتماد', en: 'Move to “{stage}” & approve' },
  'flow.movedClosed.toast': {
    ar: 'تم نقل المهمة إلى «{stage}» وتسجيل التقييم.',
    en: 'Task moved to “{stage}” and the score is recorded.',
  },

  'flow.deliverables': { ar: 'ملفات التسليم', en: 'Deliverables' },
  'flow.deliverablesHint': {
    ar: 'أرفق ما أنجزته فعلاً — ملف أو صورة أو تقرير، أو رابط الشيت أو الفولدر أو البوست. هذا ما سيراجعه المدير قبل الاعتماد.',
    en: 'Attach what you actually produced — a file, an image, a report, or the link to the sheet, folder or post. This is what the manager reviews before approving.',
  },
  'flow.noDeliverables': { ar: 'لا توجد مرفقات بعد.', en: 'Nothing attached yet.' },
  'flow.addFile': { ar: 'إرفاق ملف', en: 'Attach a file' },
  'flow.addLink': { ar: 'إرفاق رابط', en: 'Attach a link' },
  'flow.linkPrompt': {
    ar: 'الصق رابط التسليم — شيت أو فولدر درايف أو فيجما أو بوست منشور:',
    en: 'Paste the deliverable link — a sheet, a Drive folder, Figma, a live post:',
  },
  'flow.uploading': { ar: 'جارٍ الرفع…', en: 'Uploading…' },
  'flow.fileLimit': { ar: 'ملف حتى ١٠ ميجابايت، أو رابط.', en: 'A file up to 10 MB, or a link.' },
  'flow.removeFile': { ar: 'إزالة المرفق', en: 'Remove attachment' },
  'flow.confirmRemoveFile': { ar: 'إزالة «{name}»؟', en: 'Remove “{name}”?' },
  'flow.uploadedBy': { ar: 'رفعه {name}', en: 'by {name}' },

  'flow.submitTitle': { ar: 'تسليم المهمة للمراجعة', en: 'Submit this task for review' },
  'flow.submitHint': {
    ar: 'ارفع التسليم لو فيه ملف أو رابط، أو اكتب بس اللي عملته. بعدها تمر بالمراجعة ثم الموافقة النهائية والتقييم.',
    en: 'Attach a file or link if there is one, or just write what you did. It then passes through review, final approval and scoring.',
  },
  'flow.submitNote': { ar: 'اللي عملته', en: 'What you did' },
  'flow.submitNotePlaceholder': {
    ar: 'مثال: التصميمات الثلاثة النهائية بعد تعديلات البراند…',
    en: 'e.g. the three final designs after the brand revisions…',
  },
  'flow.needSomething': {
    ar: 'اكتب اللي عملته، أو أرفق ملف أو رابط — واحدة منهم تكفي.',
    en: 'Write what you did, or attach a file or link — either one is enough.',
  },
  'flow.noDeliverableHint': {
    ar: 'مفيش مرفقات. لو المهمة دي مالهاش ملف، اكتب في الخانة فوق اللي عملته وسلّمها عادي.',
    en: 'Nothing attached. If this task has no file, just write what you did above and hand it in.',
  },
  'flow.submitted.toast': { ar: 'تم التسليم — المهمة الآن عند المدير.', en: 'Submitted — it is with your manager now.' },
  'flow.started.toast': { ar: 'بدأ العمل على المهمة.', en: 'Work started.' },

  'flow.reviewTitle': { ar: 'المراجعة والتقييم', en: 'Review & score' },
  'flow.reviewHint': {
    ar: 'افتح المرفقات، حدّد التقييم، ثم اختر: تروح «منجزة» ولا ترجع «إعادة عمل» مع سبب واضح.',
    en: 'Open the deliverables, set the score, then choose: it goes to Done, or back to Rework with a clear reason.',
  },
  'flow.personalTrainingReviewHint': {
    ar: 'اعتمد المهمة أو ارجعها لصاحبها مع توضيح التعديلات المطلوبة.',
    en: 'Approve the task or send it back with the changes needed.',
  },
  'flow.marketingReviewTitle': { ar: 'مراجعة التسليم', en: 'Review deliverables' },
  'flow.marketingReviewHint': {
    ar: 'راجعي التسليم ثم اختاري: يرجع «إعادة عمل» مع سبب واضح، أو ينتقل «قيد الموافقة» من غير تقييم.',
    en: 'Review the deliverables, then send them back to Rework with a clear reason or pass them to Pending approval without a score.',
  },
  'flow.sendToApproval': { ar: 'تحويل لقيد الموافقة', en: 'Pass to approval' },
  'flow.sentToApproval.toast': {
    ar: 'تمت المراجعة وانتقلت المهمة إلى قيد الموافقة.',
    en: 'Review passed and the task moved to Pending approval.',
  },
  'flow.finalApprovalTitle': { ar: 'الموافقة النهائية والتقييم', en: 'Final approval & score' },
  'flow.finalApprovalHint': {
    ar: 'حدّد التقييم النهائي؛ بعد الموافقة تنتقل المهمة إلى «منجزة».',
    en: 'Set the final score. Approving moves the task to Done.',
  },
  'flow.finalApprove': { ar: 'موافقة نهائية ← منجزة', en: 'Final approve → Done' },
  'flow.weakScoreHint': {
    ar: 'التقييم ده «دون المتوقع» — الأنسب ترجّعها «إعادة عمل» مع السبب بدل ما تقفلها بتقييم ضعيف.',
    en: 'That score is “below expectations” — better to send it back to Rework with a reason than to close it on a poor score.',
  },
  'flow.submittedBy': { ar: 'سلّمها {name} · {when}', en: 'Submitted by {name} · {when}' },
  'flow.onTime': { ar: 'سُلّمت في الموعد', en: 'Delivered on time' },
  'flow.late': { ar: 'سُلّمت بعد الموعد', en: 'Delivered late' },
  'flow.scoreLabel': { ar: 'التقييم من ١٠٠', en: 'Score out of 100' },
  'flow.reworkPenaltyPreview': {
    ar: 'بسبب مرات إعادة العمل سيُخصم {percent}٪: التقييم {raw} والنهائي {final}.',
    en: 'Rework deducts {percent}%: entered score {raw}, final score {final}.',
  },
  'flow.reworkPenaltyApplied': {
    ar: 'شامل خصم Rework بنسبة {percent}٪',
    en: 'Includes a {percent}% Rework deduction',
  },
  'flow.returnPenaltyPreview': {
    ar: 'بعد الإرجاع ده، إجمالي خصم إعادة العمل هيبقى {percent}٪ من التقييم النهائي.',
    en: 'After this return, the cumulative deduction will be {percent}% of the final score.',
  },
  'flow.reviewNote': { ar: 'ملاحظات للموظف', en: 'Notes for the assignee' },
  'flow.reviewNotePlaceholder': { ar: 'ما كان جيداً، وما يمكن تحسينه…', en: 'What was good, what could be better…' },
  'flow.returnReason': { ar: 'سبب الإرجاع', en: 'Why it is going back' },
  'flow.returnReasonPlaceholder': {
    ar: 'اكتب المطلوب تعديله بالتحديد…',
    en: 'Say exactly what needs to change…',
  },
  'flow.returnReasonRequired': {
    ar: 'اكتب سبب الإرجاع أولاً — الموظف يحتاج أن يعرف ما المطلوب.',
    en: 'Write why it is going back first — they need to know what to change.',
  },
  'flow.approved.toast': { ar: 'تم اعتماد المهمة وتسجيل التقييم.', en: 'Approved, and the score is recorded.' },
  'flow.returned.toast': { ar: 'رجعت المهمة للموظف مع ملاحظاتك.', en: 'Sent back with your notes.' },
  'flow.reopened.toast': { ar: 'أُعيد فتح المهمة.', en: 'Task reopened.' },
  'flow.published.toast': { ar: 'تمت الموافقة النهائية ونُقلت المهمة إلى منجزة.', en: 'Final approval recorded and task marked done.' },
  'flow.resetPending.toast': { ar: 'رجعت المهمة إلى Pending.', en: 'Task returned to Pending.' },

  'flow.awaitingYou': { ar: 'بانتظار مراجعتك', en: 'Waiting for your review' },
  'flow.awaitingManager': { ar: 'عند المدير للمراجعة', en: 'With the manager' },
  'flow.returnedBadge': { ar: 'رجعت للتعديل', en: 'Sent back' },
  'flow.returnedOnce': { ar: 'أُعيدت مرة واحدة', en: 'Returned once' },
  'flow.returnedTwice': { ar: 'أُعيدت مرتين', en: 'Returned twice' },
  'flow.returnedTimes': { ar: 'أُعيدت {n} مرات', en: 'Returned {n}×' },
  'flow.verdictApproved': { ar: 'اعتُمدت', en: 'Approved' },
  'flow.reviewPassed': { ar: 'اجتازت المراجعة', en: 'Review passed' },
  'flow.verdictChanges': { ar: 'طُلب تعديلها', en: 'Changes requested' },
  'flow.scoredBy': { ar: 'قيّمها {name}', en: 'Scored by {name}' },
  'flow.managerOnly': {
    ar: 'الاعتماد من صلاحية المدير — سلّم المهمة للمراجعة أولاً.',
    en: 'Only a manager closes a task — submit it for review first.',
  },
  'flow.reviewQueue': { ar: 'للمراجعة', en: 'To review' },
  'flow.reviewQueueEmpty': { ar: 'لا شيء بانتظار المراجعة', en: 'Nothing waiting for review' },
  'flow.reviewQueueEmptyBody': {
    ar: 'كل ما سُلّم تمت مراجعته. سيظهر هنا أي تسليم جديد فور وصوله.',
    en: 'Everything handed in has been reviewed. New submissions land here.',
  },
  'flow.reviewQueueHint': {
    ar: 'الأقدم أولاً — المراجعة تسبق العمل الجديد، وإلا تكدّست عند المدير.',
    en: 'Oldest first — review comes before new work, or it piles up on you.',
  },
  'flow.waitingSince': { ar: 'بانتظار المراجعة {when}', en: 'Waiting since {when}' },
  'flow.reviewedSince': { ar: 'اتراجعت {when}', en: 'Reviewed {when}' },
  'flow.reviewQueueWaiting': { ar: 'بانتظار المراجعة', en: 'Waiting for review' },
  'flow.reviewQueueDone': { ar: 'اتراجعت واتقفلت', en: 'Reviewed & done' },
  'flow.reviewHistory': { ar: 'سجل المراجعات', en: 'Reviewed history' },
  'flow.reviewHistoryEmpty': {
    ar: 'لا توجد مراجعات مقفولة في هذه الفترة.',
    en: 'No reviewed work closed in this period.',
  },
  'drafts.restored': {
    ar: 'رجّعنا النص اللي كتبته ولسه ما اتبعتش.',
    en: 'Your unsent text was restored.',
  },
  'drafts.formRestored': {
    ar: 'فيه تعديلات ما اتحفظتش من المرة اللي فاتت ورجّعناها. اضغط «حفظ» عشان تثبّتها.',
    en: 'Unsaved changes from last time were restored. Press Save to keep them.',
  },
  'drafts.discard': { ar: 'تجاهلها', en: 'Discard' },
  'drafts.newRestored': {
    ar: 'رجّعنا المهمة اللي كنت بتكتبها ولسه ما اتضافتش. اضغط «إضافة» عشان تنشئها.',
    en: 'The task you were writing, never added, was restored. Press Add to create it.',
  },
  'flow.timeline': { ar: 'المسار', en: 'Timeline' },
  'flow.properties': { ar: 'الخصائص', en: 'Properties' },
  'flow.createdOn': { ar: 'أُنشئت', en: 'Created' },
  'flow.startedOn': { ar: 'بدأ العمل', en: 'Started' },
  'flow.submittedOn': { ar: 'سُلّمت', en: 'Submitted' },
  'flow.reviewedOn': { ar: 'روجعت', en: 'Reviewed' },
  'flow.noScoreYet': { ar: 'لم تُقيّم بعد', en: 'Not scored yet' },
  'flow.selfReview': {
    ar: 'أنت المسؤول عن هذه المهمة وأنت من يراجعها.',
    en: 'You own this task and you are also reviewing it.',
  },
  'flow.readOnly': {
    ar: 'أنت تشاهد هذه المهمة فقط — لا يمكنك تعديلها.',
    en: 'You are viewing this task; you cannot change it.',
  },

  'performance.title': { ar: 'نظرة عامة على الأداء', en: 'Performance overview' },
  'performance.selfHint': {
    ar: 'هذه أرقامك أنت فقط؛ تقييمات زملائك خاصة.',
    en: 'These are your figures only; colleagues’ scores stay private.',
  },
  'performance.teamHint': {
    ar: 'أداء أعضاء الفريق والالتزام بالتسليم والتقييم النهائي.',
    en: 'Team delivery, timeliness and final scores.',
  },
  'performance.total': { ar: 'إجمالي المهام', en: 'Total tasks' },
  'performance.completed': { ar: 'تمت الموافقة', en: 'Approved' },
  'performance.completionRate': { ar: 'نسبة الإنجاز', en: 'Completion rate' },
  'performance.onTime': { ar: 'التسليم في الموعد', en: 'On-time delivery' },
  'performance.averageScore': { ar: 'متوسط التقييم', en: 'Average score' },
  'performance.overdue': { ar: 'متأخرة', en: 'Overdue' },
  'performance.awaitingReview': { ar: 'بانتظار المراجعة', en: 'Awaiting review' },
  'performance.firstPass': { ar: 'اعتماد من أول مرة', en: 'First-pass approval' },
  'performance.firstPassHint': {
    ar: 'نسبة ما اعتُمد دون إرجاع. انخفاضها غالباً يعني أن الطلب لم يكن واضحاً.',
    en: 'Approved without a single return. A low number usually means the brief was unclear.',
  },
  'performance.returned': { ar: 'أُعيدت للتعديل', en: 'Sent back' },
  'performance.reworkNow': { ar: 'Rework حاليًا', en: 'In Rework now' },
  'performance.daysWithoutTasks': { ar: 'أيام بدون مهام', en: 'Days without tasks' },
  'performance.idleDates': { ar: 'بدون مهام', en: 'No tasks' },
  'performance.from': { ar: 'من', en: 'From' },
  'performance.to': { ar: 'إلى', en: 'To' },
  'performance.person': { ar: 'الموظف', en: 'Employee' },
  'performance.active': { ar: 'مفتوحة', en: 'Open' },
  'performance.noData': { ar: 'لا توجد بيانات أداء بعد.', en: 'No performance data yet.' },
  'performance.statusMix': { ar: 'توزيع الحالات', en: 'Status mix' },

  'reworkGuard.title': { ar: 'عندك مهام رجعت لإعادة العمل', en: 'You have tasks in Rework' },
  'reworkGuard.hint': {
    ar: 'لازم تفتح مهام إعادة العمل وتشوف ملاحظات المراجع قبل ما تكمل استخدام النظام.',
    en: 'Open the Rework queue and read the reviewer notes before continuing.',
  },
  'reworkGuard.penalty': {
    ar: 'خصم التقييم التراكمي: {percent}٪',
    en: 'Cumulative score deduction: {percent}%',
  },
  'reworkGuard.open': { ar: 'افتح مهام إعادة العمل', en: 'Open Rework tasks' },
  'reworkGuard.filter': { ar: 'عرض مهام إعادة العمل فقط', en: 'Showing Rework tasks only' },

  'profile.viewProfile': { ar: 'الملف الشخصي', en: 'Profile' },
  'profile.notFound': {
    ar: 'هذا الموظف غير موجود، أو ليس ضمن من يمكنك الاطلاع عليهم.',
    en: 'No such employee, or they are outside what you may see.',
  },
  'profile.remaining': { ar: 'مهام فاضلة', en: 'Still open' },
  'profile.done': { ar: 'مهام منجزة', en: 'Finished' },
  'profile.noOpen': { ar: 'لا توجد مهام مفتوحة.', en: 'Nothing open right now.' },
  'profile.noDone': { ar: 'لم تُنجز أي مهمة بعد.', en: 'Nothing finished yet.' },
  'profile.metricsPrivate': {
    ar: 'أرقام الأداء والتقييم خاصة بصاحبها ومديره.',
    en: 'Performance figures stay between this person and their manager.',
  },
  'profile.self': { ar: 'ملفك الشخصي', en: 'Your profile' },
  'profile.lastSeen': { ar: 'آخر دخول {when}', en: 'Last signed in {when}' },
  'profile.neverSignedIn': { ar: 'لم يسجّل دخوله بعد', en: 'Never signed in' },
  'priority.urgent': { ar: 'عاجلة', en: 'Urgent' },
  'priority.high': { ar: 'مهمة', en: 'High' },
  'priority.normal': { ar: 'عادية', en: 'Normal' },
  'priority.low': { ar: 'مؤجلة', en: 'Low' },

  /* ── users ───────────────────────────────────────────────── */
  'users.title': { ar: 'المستخدمون', en: 'Users' },
  'users.subtitle': { ar: 'من يدخل المساحة، وما المسموح له بفعله.', en: 'Who can sign in, and what they are allowed to do.' },
  'users.new': { ar: 'مستخدم جديد', en: 'New user' },
  'users.active': { ar: 'نشطون', en: 'Active' },
  'users.disabled': { ar: 'موقوفون', en: 'Disabled' },
  'users.disabledBadge': { ar: 'موقوف', en: 'Disabled' },
  'users.none': { ar: 'لا يوجد مستخدمون في هذه القائمة', en: 'No users in this list' },
  'users.search': { ar: 'ابحث بالاسم أو الإيميل أو القسم أو الدور…', en: 'Search by name, email, department or role…' },
  'users.noMatch': { ar: 'لا يوجد مستخدم مطابق', en: 'No matching users' },
  'users.noMatchHint': { ar: 'جرّب كلمة أخرى، أو ابحث في «الكل».', en: 'Try another word, or search in “All”.' },
  'users.clearSearch': { ar: 'مسح البحث', en: 'Clear search' },
  'users.roleDefaults': { ar: 'صلاحيات الدور', en: 'Role defaults' },
  'users.customPermissions': { ar: 'صلاحيات مخصصة', en: 'Custom permissions' },
  'users.appsCount': { ar: '{n} تطبيقات', en: '{n} apps' },
  'users.allApps': { ar: 'جميع التطبيقات', en: 'All apps' },
  'users.lastLogin': { ar: 'آخر دخول {when}', en: 'Last seen {when}' },
  'users.neverLoggedIn': { ar: 'لم يسجل الدخول بعد', en: 'Never signed in' },
  'users.name': { ar: 'الاسم', en: 'Name' },
  'users.jobTitle': { ar: 'مسمى وظيفي إضافي', en: 'Additional job title' },
  'users.jobTitlePlaceholder': { ar: 'مثال: أخصائي مبيعات', en: 'e.g. Sales specialist' },
  'users.newPassword': { ar: 'كلمة مرور جديدة', en: 'New password' },
  'users.leaveBlank': { ar: 'اتركها فارغة إذا لم ترغب في تغييرها.', en: 'Leave blank to keep the current one.' },
  'users.copyPassword': {
    ar: 'انسخ كلمة المرور هذه وأرسلها للموظف — لن تُعرض مرة أخرى بعد الحفظ.',
    en: 'Copy this password and send it to them — it is not shown again after saving.',
  },
  'users.role': { ar: 'مستوى الصلاحية', en: 'Access role' },
  'users.permissions': { ar: 'الصلاحيات', en: 'Permissions' },
  'users.resetToRole': { ar: 'العودة لصلاحيات الدور', en: 'Reset to role defaults' },
  'users.followingRole': { ar: 'تتبع الدور — عدّل أي مربع لتخصيصها', en: 'Following the role — tick any box to customise' },
  'users.allowedApps': { ar: 'التطبيقات المسموح بها', en: 'Allowed apps' },
  'users.allAppsIncludingNew': { ar: 'جميع التطبيقات (وأي تطبيق جديد)', en: 'All apps (including new ones)' },
  'users.adminSeesAll': {
    ar: 'مدير النظام يرى جميع التطبيقات دائماً، مهما كان المحدد هنا.',
    en: 'An administrator always sees every app, whatever is ticked here.',
  },
  'users.userDepartment': { ar: 'القسم', en: 'Department' },
  'users.userDepartmentHint': { ar: 'يحدد لوحة المهام التي تُفتح افتراضياً.', en: 'Sets which task board opens by default.' },
  'users.subteam': { ar: 'الفريق الفرعي', en: 'Sub-team' },
  'users.subteamHint': {
    ar: 'يظهر عند وجود شجرة تنظيمية داخل القسم.',
    en: 'Shown when the department has an organisational tree.',
  },
  'users.jobRole': { ar: 'الدور الوظيفي', en: 'Job role' },
  'users.chooseSubteamFirst': { ar: 'اختر الفريق الفرعي أولاً', en: 'Choose a sub-team first' },
  'users.added': { ar: 'تمت إضافة المستخدم.', en: 'User added.' },
  'users.saved': { ar: 'تم تحديث البيانات.', en: 'Details updated.' },
  'users.confirmDisable': { ar: 'إيقاف حساب «{name}»؟', en: 'Disable “{name}”?' },
  'users.confirmEnable': { ar: 'إعادة تفعيل حساب «{name}»؟', en: 'Re-enable “{name}”?' },
  'users.disabledDone': { ar: 'تم إيقاف الحساب.', en: 'Account disabled.' },
  'users.enabledDone': { ar: 'تمت إعادة تفعيل الحساب.', en: 'Account re-enabled.' },
  'users.confirmDelete': {
    ar: 'حذف «{name}» نهائياً؟ ستبقى مهامه موجودة بلا مسؤول.',
    en: 'Delete “{name}” permanently? Their tasks stay, unassigned.',
  },
  'users.deletedWithTasks': { ar: 'تم الحذف. {n} مهمة أصبحت بلا مسؤول.', en: 'Deleted. {n} task(s) are now unassigned.' },
  'users.deleted': { ar: 'تم حذف المستخدم.', en: 'User deleted.' },
  'role.admin': { ar: 'مدير النظام', en: 'Administrator' },
  'role.manager': { ar: 'مدير', en: 'Manager' },
  'role.member': { ar: 'موظف', en: 'Member' },
  'role.viewer': { ar: 'مشاهدة فقط', en: 'Viewer' },
  'role.admin.desc': {
    ar: 'صلاحية كاملة: المستخدمون والتطبيقات والإعدادات وجميع المهام.',
    en: 'Full access: users, apps, settings and every task.',
  },
  'role.manager.desc': {
    ar: 'يرى ويعدّل مهام فريقه، ويشاهد أداء أعضائه ويصدّره.',
    en: 'Sees and edits their team’s tasks, performance and exports.',
  },
  'role.member.desc': {
    ar: 'يرى مهام فريقه، ويعدّل مهامه، ويشاهد أداءه هو فقط.',
    en: 'Sees the team board, edits their tasks and sees only their performance.',
  },
  'role.viewer.desc': {
    ar: 'يفتح التطبيقات المسموح بها ويقرأ المهام دون تعديل.',
    en: 'Opens allowed apps and reads tasks without editing.',
  },
  'perm.apps.view': { ar: 'فتح التطبيقات', en: 'Open apps' },
  'perm.apps.manage': { ar: 'إضافة التطبيقات وتعديلها', en: 'Add and edit apps' },
  'perm.tasks.view': { ar: 'رؤية المهام', en: 'View tasks' },
  'perm.tasks.view_team': { ar: 'رؤية مهام الفريق', en: 'View team tasks' },
  'perm.tasks.view_all': { ar: 'رؤية مهام الشركة كلها', en: 'View all company tasks' },
  'perm.tasks.create': { ar: 'إنشاء المهام', en: 'Create tasks' },
  'perm.tasks.assign': { ar: 'إسناد المهام وتحديد مواعيدها', en: 'Assign tasks and set their dates' },
  'perm.tasks.edit_any': { ar: 'تعديل أي مهمة', en: 'Edit any task' },
  'perm.tasks.review': { ar: 'مراجعة المسلَّم وإرجاعه', en: 'Review deliverables and send back' },
  'perm.tasks.approve': { ar: 'اعتماد المهام وإعادة فتحها', en: 'Approve and reopen tasks' },
  'perm.tasks.score': { ar: 'تقييم الأداء ورؤية تقييمات الفريق', en: 'Score work and see team scores' },
  'perm.tasks.publish': { ar: 'الاعتماد النهائي ونقل المهمة لمنجزة', en: 'Final approval and mark work done' },
  'perm.tasks.reset_pending': {
    ar: 'إرجاع مهام التسويق من أي مرحلة إلى Pending',
    en: 'Return Marketing tasks from any stage to Pending',
  },
  'perm.tasks.move_any': {
    ar: 'نقل المهمة بين أي مرحلتين بتجاوز مسار الاعتماد (النقل لمنجزة يطلب تقييماً)',
    en: 'Move a task between any two stages, bypassing the workflow (a move to Done asks for a score)',
  },
  'management.title': { ar: 'الإدارة', en: 'Management' },
  'perm.management.view': { ar: 'فتح لوحة الإدارة', en: 'Open the management desk' },
  'perm.calendar.booking': {
    ar: 'نشر صفحة حجز للعملاء',
    en: 'Publish a client booking page',
  },
  'perm.management.manage': {
    ar: 'تسجيل وتعديل بنود الإدارة',
    en: 'File and edit management items',
  },
  'perm.offices.manage': {
    ar: 'تعديل المكاتب ونقل الموظفين بينها',
    en: 'Edit rooms and move people between desks',
  },
  'perm.tasks.archive': { ar: 'أرشفة المهام وإعادتها', en: 'Archive tasks and restore them' },
  'perm.tasks.delete_any': { ar: 'حذف المؤرشف نهائياً', en: 'Permanently delete archived tasks' },
  'perm.tasks.export': { ar: 'تصدير مهام الفريق', en: 'Export team tasks' },
  'perm.hr.view': { ar: 'رؤية ملفات موظفي HR', en: 'View HR employee records' },
  'perm.hr.people.team': { ar: 'الموظفون: رؤية فريقه فقط (كل من تحته في Odoo)', en: 'People: only their own team (everyone below them in Odoo)' },
  'perm.hr.manage': { ar: 'تحديث وتعديل بيانات HR', en: 'Import and edit HR data' },
  'perm.hr.payroll': { ar: 'رؤية وتعديل الرواتب والتأمينات', en: 'View and edit payroll and insurance' },
  'perm.hr.recruitment.view': { ar: 'التوظيف: رؤية مكتب التوظيف كاملاً', en: 'Recruitment: see the whole recruitment desk' },
  'perm.hr.recruitment.request': { ar: 'التوظيف: تقديم طلب وظيفة', en: 'Recruitment: submit job requests' },
  'perm.hr.recruitment.review': { ar: 'التوظيف: مراجعة طلبات القسم', en: 'Recruitment: department review of requests' },
  'perm.hr.recruitment.approve': { ar: 'التوظيف: الاعتماد النهائي وبدء التعيين', en: 'Recruitment: final approval and start hiring' },
  'perm.hr.recruitment.assign': { ar: 'التوظيف: إسناد المسؤول وإدارة الوظائف النشطة', en: 'Recruitment: assign recruiters and run active hiring' },
  'perm.hr.recruitment.offers': { ar: 'التوظيف: إعداد وإرسال عروض العمل', en: 'Recruitment: prepare and send job offers' },
  'perm.hr.recruitment.extend': { ar: 'التوظيف: مد مهلة الـSLA (صلاحية مخصصة)', en: 'Recruitment: extend an SLA deadline (dedicated)' },
  'perm.hr.recruitment.override_capacity': { ar: 'التوظيف: تجاوز حد السعة بسبب مكتوب', en: 'Recruitment: override a capacity limit with a reason' },
  'perm.hr.recruitment.kpi.review': { ar: 'التوظيف: تسجيل خصومات مؤشرات الأداء', en: 'Recruitment: record KPI deductions' },
  'perm.hr.recruitment.rewards.manage': { ar: 'التوظيف: اعتماد دفعات المكافآت', en: 'Recruitment: approve reward batches' },
  'perm.hr.personnel.view': { ar: 'شئون العاملين: الرؤية', en: 'Personnel: view' },
  'perm.hr.personnel.manage': { ar: 'شئون العاملين: إدارة الطلبات والتهيئة والإخلاء', en: 'Personnel: manage requests, onboarding and clearance' },
  'perm.hr.performance.review': { ar: 'الأداء: إجراء التقييمات الربع سنوية', en: 'Performance: run quarterly reviews' },
  'perm.hr.performance.team_view': { ar: 'عرض أداء وKPI الفريق فقط، دون باقي HR أو التعديل', en: 'View team performance and KPI only, without other HR areas or editing' },
  'perm.hr.kpi.department_edit': { ar: 'إدخال مؤشرات الأداء لقسمه فقط', en: 'Enter KPI scorecards for their department only' },
  'perm.hr.settings.manage': { ar: 'إعدادات HR: القواعد والمهل والمكافآت', en: 'HR settings: rules, SLAs and rewards' },
  'perm.users.view': { ar: 'رؤية المستخدمين', en: 'View users' },
  'perm.users.manage': { ar: 'إضافة المستخدمين وتعديلهم', en: 'Add and edit users' },
  'perm.events.manage_layout': {
    ar: 'ترتيب جدول الإيفينتات (الباقات والمستويات)',
    en: 'Arrange the Events schedule (packages and levels)',
  },
  'perm.events.edit_odoo': {
    ar: 'تعديل مواعيد ومحاضرين الإيفنتات في Odoo عن طريق مساعد',
    en: 'Change course dates and instructors in Odoo through Mosaed',
  },
  'perm.data_analysis.view': { ar: 'مشاهدة موديول تحليل البيانات', en: 'View the Data Analysis dashboard' },
  'perm.settings.manage': { ar: 'الدخول لإعدادات المساحة', en: 'Access workspace settings' },
  'perm.elearning_production.view': { ar: 'إنتاج المحتوى: رؤية كل الكورسات', en: 'E-Learning Production: see every course' },
  'perm.elearning_production.course.create': { ar: 'إنتاج المحتوى: إنشاء كورس', en: 'E-Learning Production: create courses' },
  'perm.elearning_production.course.edit': { ar: 'إنتاج المحتوى: تعديل أي كورس', en: 'E-Learning Production: edit any course' },
  'perm.elearning_production.course.delete': { ar: 'إنتاج المحتوى: أرشفة الكورسات', en: 'E-Learning Production: archive courses' },
  'perm.elearning_production.lesson.create': { ar: 'إنتاج المحتوى: إضافة دروس', en: 'E-Learning Production: add lessons' },
  'perm.elearning_production.lesson.edit': { ar: 'إنتاج المحتوى: تعديل الدروس وترتيبها', en: 'E-Learning Production: edit and reorder lessons' },
  'perm.elearning_production.asset.assign': { ar: 'إنتاج المحتوى: إسناد الأعمال', en: 'E-Learning Production: assign work' },
  'perm.elearning_production.asset.edit': { ar: 'إنتاج المحتوى: العمل على أي مرحلة', en: 'E-Learning Production: work on any stage' },
  'perm.elearning_production.asset.submit': { ar: 'إنتاج المحتوى: الإرسال للمراجعة', en: 'E-Learning Production: submit for review' },
  'perm.elearning_production.asset.review': { ar: 'إنتاج المحتوى: المراجعة وطلب التعديل', en: 'E-Learning Production: review and request changes' },
  'perm.elearning_production.asset.approve': { ar: 'إنتاج المحتوى: الاعتماد', en: 'E-Learning Production: approve' },
  'perm.elearning_production.asset.reopen': { ar: 'إنتاج المحتوى: إعادة فتح المعتمد', en: 'E-Learning Production: reopen approved work' },
  'perm.elearning_production.asset.lock': { ar: 'إنتاج المحتوى: قفل المعتمد', en: 'E-Learning Production: lock approved work' },
  'perm.elearning_production.dependency.override': { ar: 'إنتاج المحتوى: تجاوز ترتيب المراحل', en: 'E-Learning Production: override stage order' },
  'perm.elearning_production.team.manage': { ar: 'إنتاج المحتوى: إدارة فرق الكورسات', en: 'E-Learning Production: manage course teams' },
  'perm.elearning_production.report.view': { ar: 'إنتاج المحتوى: التقارير', en: 'E-Learning Production: view reports' },
  'perm.elearning_production.admin': { ar: 'إنتاج المحتوى: صلاحية كاملة', en: 'E-Learning Production: full control' },
  'perm.elearning_production.run.manage': { ar: 'إنتاج المحتوى: بدء دورات الإنتاج وإدارتها', en: 'E-Learning Production: start and manage production runs' },
  'perm.elearning_production.task.work': { ar: 'إنتاج المحتوى: العمل على أي مهمة', en: 'E-Learning Production: work on any task' },
  'perm.elearning_production.task.assign': { ar: 'إنتاج المحتوى: إسناد المهام', en: 'E-Learning Production: assign tasks' },
  'perm.elearning_production.task.review': { ar: 'إنتاج المحتوى: مراجعة المهام', en: 'E-Learning Production: review tasks' },
  'perm.elearning_production.task.approve': { ar: 'إنتاج المحتوى: اعتماد المهام', en: 'E-Learning Production: approve tasks' },
  'perm.elearning_production.task.waive': { ar: 'إنتاج المحتوى: تخطي المهام الشرطية بسبب', en: 'E-Learning Production: waive conditional tasks with a reason' },
  'perm.elearning_production.task.reopen': { ar: 'إنتاج المحتوى: إعادة فتح المهام المنتهية', en: 'E-Learning Production: reopen finished tasks' },
  'perm.elearning_production.release.signoff': { ar: 'إنتاج المحتوى: اعتماد الإصدارات', en: 'E-Learning Production: sign off releases' },
  'perm.elearning_production.release.publish': { ar: 'إنتاج المحتوى: نشر الإصدارات', en: 'E-Learning Production: publish releases' },
  'perm.elearning_production.template.admin': { ar: 'إنتاج المحتوى: إدارة قوالب سير العمل', en: 'E-Learning Production: manage workflow templates' },
  'perm.elearning_production.experts.sensitive': { ar: 'إنتاج المحتوى: بيانات المرشحين والعقود', en: 'E-Learning Production: candidate records and contracts' },

  /* ── visibility scope ────────────────────────────────────── */
  'scope.label': { ar: 'نطاق الرؤية', en: 'Task visibility' },
  'scope.hint': {
    ar: 'يضيّق ما يراه هذا الشخص من المهام. لا يمكن أن يوسّع أكثر مما يسمح به دوره.',
    en: 'Narrows what this person sees. It can never widen beyond what their role allows.',
  },
  'scope.role': { ar: 'حسب الدور (الافتراضي)', en: 'Follow the role (default)' },
  'scope.own': { ar: 'مهامه هو فقط', en: 'Only their own tasks' },
  'scope.subteam': { ar: 'فريقه الفرعي', en: 'Their sub-team' },
  'scope.department': { ar: 'القسم كله', en: 'The whole department' },
  'scope.all': { ar: 'كل الأقسام', en: 'Every department' },
  'scope.needsSubteam': {
    ar: 'هذا الشخص ليس له فريق فرعي — نطاق «الفريق الفرعي» سيقصر رؤيته على مهامه هو.',
    en: 'This person has no sub-team — “sub-team” scope leaves them seeing only their own tasks.',
  },

  /* ── join / invite links ─────────────────────────────────── */
  'join.tagline': { ar: 'إنشاء حسابك في مساحة عمل إنجوسوفت', en: 'Create your Engosoft workspace account' },
  'join.title': { ar: 'إنشاء حساب', en: 'Create your account' },
  'join.subtitle': { ar: 'املأ بياناتك واختر مكانك في الهيكل.', en: 'Fill in your details and pick where you sit.' },
  'join.approvalNotice': {
    ar: 'الرابط يسمح لك بإرسال طلب الانضمام فقط؛ الحساب يُفعّل بعد موافقة مدير النظام.',
    en: 'This link lets you submit a join request; the account activates once an administrator approves it.',
  },
  'join.googleHint': {
    ar: 'استخدم حساب Google لإكمال اسمك وإيميلك والدخول بدون كلمة مرور جديدة.',
    en: 'Use Google to complete your name and email and sign in without creating another password.',
  },
  'join.orPassword': { ar: 'أو أنشئ الحساب بكلمة مرور', en: 'or create it with a password' },
  'join.changeGoogle': { ar: 'تغيير', en: 'Change' },
  'join.submitGoogle': { ar: 'إرسال طلب الانضمام', en: 'Submit join request' },
  'join.googleInvalid': { ar: 'بيانات حساب جوجل غير صالحة. حاول مرة أخرى.', en: 'That Google identity is invalid. Try again.' },
  'join.googleLoadFailed': { ar: 'تعذّر تحميل تسجيل Google. أعد المحاولة.', en: 'Google sign-up could not load. Try again.' },
  'join.googleNotConfigured': { ar: 'تسجيل Google غير مفعّل على الخادم بعد.', en: 'Google sign-up is not configured on the server yet.' },
  'join.department': { ar: 'القسم', en: 'Department' },
  'join.departmentHint': { ar: 'اختر القسم الذي تعمل به.', en: 'Pick the department you work in.' },
  'join.subteam': { ar: 'الفريق الفرعي', en: 'Sub-team' },
  'join.subteamHint': {
    ar: 'يحدد الفرع الذي تنتمي له داخل القسم.',
    en: 'Sets which branch of the department you belong to.',
  },
  'join.choose': { ar: 'اختر', en: 'Choose' },
  'join.confirmPassword': { ar: 'تأكيد كلمة المرور', en: 'Confirm password' },
  'join.domainHint': { ar: 'هذا الرابط يقبل إيميلات @{domain} فقط.', en: 'This link only accepts @{domain} addresses.' },
  'join.submit': { ar: 'إنشاء الحساب', en: 'Create account' },
  'join.creating': { ar: 'جارٍ الإنشاء…', en: 'Creating…' },
  'join.nameRequired': { ar: 'اكتب اسمك الكامل.', en: 'Enter your full name.' },
  'join.pickDepartment': { ar: 'اختر القسم الذي تعمل به.', en: 'Pick the department you work in.' },
  'join.pickSubteam': { ar: 'اختر الفريق الفرعي.', en: 'Pick a sub-team.' },
  'join.haveAccount': { ar: 'عندك حساب بالفعل؟', en: 'Already have an account?' },
  'join.linkProblem': { ar: 'رابط الدعوة لا يعمل', en: 'This invite link does not work' },
  'join.doneTitle': { ar: 'تم إنشاء حسابك', en: 'Your account is created' },
  'join.doneBody': {
    ar: 'بياناتك اتسجلت وكلمة المرور اتحفظت مشفّرة.',
    en: 'Your details are saved and your password is stored encrypted.',
  },
  'join.doneBodyGoogle': {
    ar: 'تم توثيق اسمك وإيميلك بحساب Google وتسجيل طلبك.',
    en: 'Your name and email were verified by Google and your request was saved.',
  },
  'join.doneWait': {
    ar: 'الحساب في انتظار موافقة مدير النظام. هيوصلك إشعار أول ما يتفعّل، وبعدها تقدر تسجّل الدخول بنفس الإيميل وكلمة المرور.',
    en: 'The account is waiting for an administrator to approve it. You will be notified once it is active, then you can sign in with the same email and password.',
  },
  'join.doneWaitGoogle': {
    ar: 'الحساب في انتظار موافقة مدير النظام. بعد التفعيل ادخل من زر «المتابعة باستخدام Google» بنفس الحساب.',
    en: 'The account is awaiting administrator approval. Once active, use “Continue with Google” with the same account.',
  },

  /* ── invite management ───────────────────────────────────── */
  'invites.title': { ar: 'روابط الدعوة', en: 'Invite links' },
  'invites.subtitle': {
    ar: 'رابط يفتحه الموظف ليُنشئ حسابه بنفسه — ولا يُفعّل إلا بموافقتك.',
    en: 'A link an employee opens to create their own account — it only activates when you approve it.',
  },
  'invites.new': { ar: 'رابط جديد', en: 'New link' },
  'invites.none': { ar: 'لا توجد روابط دعوة بعد.', en: 'No invite links yet.' },
  'invites.label': { ar: 'اسم الرابط', en: 'Link name' },
  'invites.labelHint': { ar: 'للتمييز بينها فقط. مثال: دفعة الماركتنج يوليو', en: 'Just to tell them apart. e.g. Marketing intake, July' },
  'invites.role': { ar: 'الدور عند الإنشاء', en: 'Role on creation' },
  'invites.roleHint': {
    ar: 'الرابط لا يمنح صلاحية مدير — ترفعه يدوياً بعد الموافقة.',
    en: 'A link cannot grant manager access — promote them after approval.',
  },
  'invites.departments': { ar: 'الأقسام المسموح باختيارها', en: 'Departments they may pick' },
  'invites.departmentsHint': {
    ar: 'اتركها فارغة ليختار الموظف أي قسم، أو حدّد قسماً واحداً لتثبيته.',
    en: 'Leave empty to let them pick any, or select one to pin the link to it.',
  },
  'invites.emailDomain': { ar: 'نطاق الإيميل المسموح', en: 'Allowed email domain' },
  'invites.emailDomainHint': { ar: 'اختياري. مثال: engosoft.com', en: 'Optional. e.g. engosoft.com' },
  'invites.maxUses': { ar: 'أقصى عدد استخدامات', en: 'Maximum uses' },
  'invites.maxUsesHint': { ar: 'اتركه فارغاً لعدد غير محدود.', en: 'Leave empty for unlimited.' },
  'invites.expiresInDays': { ar: 'صلاحية الرابط (بالأيام)', en: 'Link expires in (days)' },
  'invites.created': { ar: 'تم إنشاء الرابط — انسخه وابعته.', en: 'Link created — copy it and send it.' },
  'invites.copy': { ar: 'نسخ الرابط', en: 'Copy link' },
  'invites.copied': { ar: 'تم نسخ الرابط.', en: 'Link copied.' },
  'invites.revoke': { ar: 'إلغاء', en: 'Revoke' },
  'invites.revoked': { ar: 'تم إلغاء الرابط.', en: 'Link revoked.' },
  'invites.confirmRevoke': { ar: 'إلغاء هذا الرابط؟ لن يعمل بعدها.', en: 'Revoke this link? It stops working immediately.' },
  'invites.confirmDelete': { ar: 'حذف هذا الرابط نهائياً؟', en: 'Delete this link permanently?' },
  'invites.deleted': { ar: 'تم حذف الرابط.', en: 'Link deleted.' },
  'invites.usage': { ar: '{used} من {max}', en: '{used} of {max}' },
  'invites.usageUnlimited': { ar: '{used} استخدام', en: '{used} used' },
  'invites.joinedCount': { ar: '{n} انضموا', en: '{n} joined' },
  'invites.pendingCount': { ar: '{n} في انتظار الموافقة', en: '{n} awaiting approval' },
  'invites.expiresOn': { ar: 'ينتهي {when}', en: 'Expires {when}' },
  'invites.anyDepartment': { ar: 'أي قسم', en: 'Any department' },
  'invites.state.active': { ar: 'فعّال', en: 'Active' },
  'invites.state.expired': { ar: 'منتهي', en: 'Expired' },
  'invites.state.revoked': { ar: 'ملغي', en: 'Revoked' },
  'invites.state.exhausted': { ar: 'استُنفد', en: 'Used up' },

  /* ── approvals ───────────────────────────────────────────── */
  'users.pending': { ar: 'في انتظار الموافقة', en: 'Awaiting approval' },
  'users.pendingBadge': { ar: 'بانتظار الموافقة', en: 'Pending' },
  'users.approve': { ar: 'موافقة', en: 'Approve' },
  'users.approveAndEdit': { ar: 'مراجعة الصلاحيات ثم الموافقة', en: 'Review permissions, then approve' },
  'users.confirmApprove': {
    ar: 'تفعيل حساب «{name}»؟ هيقدر يسجّل الدخول فوراً بالصلاحيات المحددة له.',
    en: 'Activate “{name}”? They will be able to sign in immediately with the permissions set for them.',
  },
  'users.approved': { ar: 'تم تفعيل الحساب.', en: 'Account activated.' },
  'users.joinedVia': { ar: 'انضم عبر رابط دعوة', en: 'Joined through an invite link' },
  'users.pendingHint': {
    ar: 'أنشأ حسابه بنفسه من رابط دعوة. راجع قسمه وصلاحياته قبل الموافقة.',
    en: 'They created this account from an invite link. Check their department and permissions before approving.',
  },

  /* ── the sign-in summary ─────────────────────────────────── */
  'summary.title': { ar: 'صباح الخير 👋', en: 'Good to see you 👋' },
  'summary.titleEvening': { ar: 'مساء الخير 👋', en: 'Good to see you 👋' },
  'summary.open': { ar: 'مهمة مفتوحة', en: 'Open' },
  'summary.overdue': { ar: 'متأخرة', en: 'Overdue' },
  'summary.dueToday': { ar: 'تسليمها النهارده', en: 'Due today' },
  'summary.unanswered': { ar: 'لسه محتاجة ردّك', en: 'Awaiting your answer' },
  'summary.awaitingMyReview': { ar: 'مستنية مراجعتك', en: 'Awaiting your review' },
  'summary.clear': {
    ar: 'مفيش حاجة مفتوحة عليك دلوقتي. يوم هادي.',
    en: 'Nothing open on your plate. Quiet day.',
  },
  'summary.openBoard': { ar: 'افتح لوحة المهام', en: 'Open the board' },
  'summary.dismiss': { ar: 'مش دلوقتي', en: 'Not now' },
  'summary.badgeLabel': { ar: '{n} مهمة مفتوحة', en: '{n} open tasks' },

  /* ── settings ────────────────────────────────────────────── */
  'settings.title': { ar: 'إعدادات المساحة', en: 'Workspace settings' },
  'settings.subtitle': {
    ar: 'التطبيقات الظاهرة في الشبكة، وسجل الحركة، وحالة النظام.',
    en: 'Which apps show in the grid, the activity log, and system status.',
  },
  'settings.tabApps': { ar: 'التطبيقات', en: 'Apps' },
  'settings.tabActivity': { ar: 'سجل الحركة', en: 'Activity' },
  'settings.tabSystem': { ar: 'النظام', en: 'System' },
  'settings.tabMcp': { ar: 'مفاتيح الـ MCP', en: 'MCP keys' },
  'settings.noPermission': { ar: 'ليست لديك صلاحية على الإعدادات', en: 'You do not have access to settings' },
  'settings.noPermissionBody': { ar: 'هذه الصفحة لمدير النظام فقط.', en: 'This page is for administrators only.' },
  'settings.appsHint': {
    ar: 'أي رابط تضيفه هنا يصبح أيقونة في الشبكة وفي شريط التطبيقات.',
    en: 'Any link you add here becomes an icon in the grid and the app bar.',
  },
  'settings.newApp': { ar: 'تطبيق جديد', en: 'New app' },
  'settings.builtin': { ar: 'أساسي', en: 'Built-in' },
  'settings.hidden': { ar: 'مخفي', en: 'Hidden' },
  'settings.internal': { ar: 'داخلي', en: 'internal' },
  'settings.hideFromGrid': { ar: 'إخفاء من الشبكة', en: 'Hide from the grid' },
  'settings.showInGrid': { ar: 'إظهار في الشبكة', en: 'Show in the grid' },
  'settings.confirmRemoveApp': { ar: 'إزالة «{name}» من الشبكة؟', en: 'Remove “{name}” from the grid?' },
  'settings.appRemoved': { ar: 'تمت إزالة التطبيق.', en: 'App removed.' },
  'settings.appHidden': {
    ar: 'تم إخفاء التطبيق من الشبكة — يفضل هنا لإظهاره وقت ما تحب.',
    en: 'Hidden from the grid — it stays here so you can bring it back.',
  },
  'settings.appShown': { ar: 'رجع التطبيق للشبكة.', en: 'Back in the grid.' },
  'settings.appAdded': { ar: 'تمت إضافة التطبيق للشبكة.', en: 'App added to the grid.' },
  'settings.appUpdated': { ar: 'تم تحديث التطبيق.', en: 'App updated.' },
  'settings.nameAr': { ar: 'الاسم بالعربية', en: 'Arabic name' },
  'settings.nameEn': { ar: 'الاسم بالإنجليزية', en: 'English name' },
  'settings.shortDesc': { ar: 'وصف مختصر', en: 'Short description' },
  'settings.descPreview': { ar: 'يظهر الوصف عند المرور فوق الأيقونة', en: 'Shown when hovering the icon' },
  'settings.appNamePreview': { ar: 'اسم التطبيق', en: 'App name' },
  'settings.link': { ar: 'الرابط', en: 'Link' },
  'settings.linkHint': { ar: 'يجب أن يبدأ بـ https://', en: 'Must start with https://' },
  'settings.repoLink': { ar: 'رابط المستودع (اختياري)', en: 'Repository link (optional)' },
  'settings.icon': { ar: 'الأيقونة', en: 'Icon' },
  'settings.color': { ar: 'اللون', en: 'Colour' },
  'settings.colorAuto': { ar: 'تلقائي', en: 'Automatic' },
  'settings.colorHint': {
    ar: 'تلقائي يدّي كل تطبيق لون مختلف عن اللي جنبه من ألوان البراند. اختار لون لو عايز تثبّته.',
    en: 'Automatic gives each app a brand colour different from its neighbours. Pick one to pin it.',
  },
  'settings.openMode': { ar: 'طريقة الفتح', en: 'How it opens' },
  'settings.openModeHint': {
    ar: '«تلقائي» يحاول فتحه داخل المساحة، وإذا رفض التطبيق يحوّله إلى تبويب جديد.',
    en: '“Automatic” tries to embed it, and falls back to a new tab if the app refuses.',
  },
  'settings.openAuto': { ar: 'تلقائي', en: 'Automatic' },
  'settings.openIframe': { ar: 'داخل المساحة دائماً', en: 'Always embedded' },
  'settings.openNewTab': { ar: 'تبويب جديد دائماً', en: 'Always a new tab' },
  'settings.openInternal': { ar: 'وحدة داخلية', en: 'Internal module' },
  'settings.noActivity': { ar: 'لا توجد حركة مسجّلة بعد', en: 'No activity recorded yet' },
  'settings.storage': { ar: 'التخزين', en: 'Storage' },
  'settings.database': { ar: 'قاعدة البيانات', en: 'Database' },
  'settings.localFile': { ar: 'ملف محلي (data/workspace.json)', en: 'Local file (data/workspace.json)' },
  'settings.uptime': { ar: 'الخادم يعمل منذ', en: 'Server up for' },
  'settings.minutes': { ar: '{n} دقيقة', en: '{n} min' },
  'settings.noServer': { ar: 'تعذّر الوصول إلى الخادم.', en: 'Could not reach the server.' },
  'settings.fileStorageWarning': {
    ar: 'التخزين حالياً ملف على القرص. على Railway أضف قاعدة Postgres وعيّن DATABASE_URL حتى لا تضيع البيانات مع كل نشر.',
    en: 'Storage is currently a file on disk. On Railway add a Postgres database and set DATABASE_URL so data survives each deploy.',
  },
  'settings.linking': { ar: 'الربط بين التطبيقات', en: 'Linking the apps' },
  'settings.linkingBody': {
    ar: 'هذه المساحة هي مصدر الهوية: توقّع رمزاً قصير العمر لكل تطبيق. ولكي يقبل أحد التطبيقات الدخول الموحّد، يجب ضبط نفس SSO_SECRET فيه والتحقق من الرمز — الخطوات في docs/SSO.md.',
    en: 'This workspace is the identity provider: it signs a short-lived token per app. For an app to accept single sign-on it needs the same SSO_SECRET and must verify the token — see docs/SSO.md.',
  },
  'activity.login': { ar: 'سجّل الدخول', en: 'signed in' },
  'activity.password.change': { ar: 'غيّر كلمة المرور', en: 'changed their password' },
  'activity.user.create': { ar: 'أضاف مستخدماً', en: 'added a user' },
  'activity.user.update': { ar: 'عدّل مستخدماً', en: 'updated a user' },
  'activity.user.delete': { ar: 'حذف مستخدماً', en: 'deleted a user' },
  'activity.app.create': { ar: 'أضاف تطبيقاً', en: 'added an app' },
  'activity.app.update': { ar: 'عدّل تطبيقاً', en: 'updated an app' },
  'activity.app.delete': { ar: 'أزال تطبيقاً', en: 'removed an app' },
  'activity.task.create': { ar: 'أضاف مهمة', en: 'created a task' },
  'activity.task.update': { ar: 'عدّل مهمة', en: 'updated a task' },
  'activity.task.reset_pending': { ar: 'أعاد مهمة إلى Pending', en: 'returned a task to Pending' },
  'activity.task.stage_override': {
    ar: 'نقل مهمة بين المراحل بصلاحية خاصة',
    en: 'moved a task across stages with an override',
  },
  'activity.task.delete': { ar: 'حذف مهمة', en: 'deleted a task' },
  'activity.mail.channel.create': { ar: 'أنشأ قناة', en: 'created a channel' },
  'activity.mail.message.send': { ar: 'أرسل رسالة', en: 'sent a message' },
  'activity.mail.message.delete': { ar: 'حذف رسالته', en: 'deleted their own message' },
  // Kept apart from the line above: the whole reason to audit a deletion is the
  // case where the message belonged to somebody else.
  'activity.mail.message.delete.other': {
    ar: 'حذف رسالة كتبها',
    en: 'deleted a message written by',
  },

  // Verb and preposition are separate so the people moved can sit between them:
  // "أضاف سارة إلى قناة «كذا»" rather than a name stranded after the sentence.
  'activity.mail.channel.member.add': { ar: 'أضاف', en: 'added' },
  'activity.mail.channel.member.remove': { ar: 'أزال', en: 'removed' },
  'activity.toChannel': { ar: 'إلى قناة', en: 'to channel' },
  'activity.fromChannel': { ar: 'من قناة', en: 'from channel' },

  /* ── audit filters ───────────────────────────────────────── */
  'activity.filter.all': { ar: 'كل النشاط', en: 'All activity' },
  'activity.filter.mailDelete': { ar: 'حذف الرسائل', en: 'Deleted messages' },
  'activity.filter.members': { ar: 'أعضاء القنوات', en: 'Channel members' },
  'activity.filter.mail': { ar: 'Qodo Mail', en: 'Qodo Mail' },
  'activity.filter.users': { ar: 'المستخدمون', en: 'Users' },
  'activity.filter.tasks': { ar: 'المهام', en: 'Tasks' },
  'activity.filter.mcp': { ar: 'طلبات الـ MCP', en: 'MCP requests' },
  'activity.mcp.read': { ar: 'قرا عبر الـ MCP', en: 'read over MCP' },
  'activity.mcp.write': { ar: 'نفّذ أكشن عبر الـ MCP', en: 'ran an action over MCP' },
  'activity.mcp.failed': { ar: 'طلب عبر الـ MCP وفشل', en: 'made an MCP request that failed' },
  'activity.mcp.unauthorized': { ar: 'محاولة اتصال بالـ MCP بتوكن غلط', en: 'MCP connection refused: wrong token' },
  'activity.mcp.key.create': { ar: 'عمل مفتاح MCP', en: 'created an MCP key' },
  'activity.mcp.key.revoke': { ar: 'ألغى مفتاح MCP', en: 'revoked an MCP key' },
  'activity.mcp.unknownCaller': { ar: 'جهة غير معروفة', en: 'Unknown caller' },
  'activity.inChannel': { ar: 'في', en: 'in' },
  'activity.inPrivate': { ar: 'في محادثة خاصة', en: 'in a private conversation' },

  /* ── assistant ───────────────────────────────────────────── */
  'assistant.title': { ar: 'Qodo AI', en: 'Qodo AI' },
  'assistant.subtitle': { ar: 'طبقة ذكاء للمهام والأداء والقرارات', en: 'Intelligence for work, performance and decisions' },
  'assistant.newChat': { ar: 'محادثة جديدة', en: 'New chat' },
  'assistant.emptyTitle': { ar: 'اسألني عن أي شيء في المساحة', en: 'Ask me anything about the workspace' },
  'assistant.emptyBody': {
    ar: 'أرى المهام والفريق والتطبيقات — لكنني لا أرى البيانات داخل كل تطبيق، وسأرشدك إلى أين تفتحه.',
    en: 'I can see tasks, people and apps — but not the data inside each app; I will point you to the right one.',
  },
  'assistant.reviewNotice': { ar: 'محادثاتك مع مساعد مسجّلة، وإدارة الشركة تقدر تراجعها.', en: 'Your conversations with the assistant are recorded and company admins can review them.' },
  'assistant.placeholder': { ar: 'اسأل، حلّل، أو اطلب موجز قرار…', en: 'Ask, analyse, or request a decision brief…' },
  'assistant.send': { ar: 'إرسال', en: 'Send' },
  'assistant.stop': { ar: 'إيقاف', en: 'Stop' },
  'assistant.thinking': { ar: 'يفكّر', en: 'Thinking' },
  'assistant.notConfigured': {
    ar: 'المساعد غير مفعّل. هيّئ QODO_AI_BASE_URL أو OPENAI_API_KEY ثم أعد تشغيل الخادم.',
    en: 'The assistant is not configured. Set QODO_AI_BASE_URL or OPENAI_API_KEY, then restart the server.',
  },
  'assistant.unreachable': { ar: 'تعذّر الوصول إلى المساعد.', en: 'Could not reach the assistant.' },
  'assistant.connError': { ar: 'حدث خطأ في الاتصال.', en: 'A connection error occurred.' },
  'assistant.confirm': { ar: 'تأكيد الإنشاء', en: 'Confirm creation' },
  'assistant.confirming': { ar: 'جارٍ الإنشاء…', en: 'Creating…' },
  'assistant.cancel': { ar: 'إلغاء', en: 'Cancel' },
  'assistant.dueDate': { ar: 'موعد التسليم', en: 'Due date' },
  'assistant.taskCreated': { ar: 'تم إنشاء المهمة بعد تأكيدك.', en: 'The task was created after your confirmation.' },
  'assistant.confirmFailed': { ar: 'تعذّر تنفيذ المهمة أو انتهت مهلة التأكيد.', en: 'The task could not be created or the confirmation expired.' },
  'assistant.suggest1': { ar: 'ما المهام المتأخرة لدينا؟', en: 'Which tasks are overdue?' },
  'assistant.suggest2': { ar: 'من المسؤول عن ماذا الآن؟', en: 'Who is working on what right now?' },
  'assistant.suggest3': { ar: 'أين أجد مصروف الإعلانات؟', en: 'Where do I find ad spend?' },
  'assistant.suggest4': { ar: 'لخّص لي أعمال هذا الأسبوع', en: 'Summarise this week’s work' },

  /* ── push ────────────────────────────────────────────────── */
  'push.enabled': { ar: 'تم تفعيل الإشعارات على هذا الجهاز.', en: 'Notifications enabled on this device.' },
  'push.denied': {
    ar: 'المتصفح رفض الإشعارات. فعّلها من إعدادات الموقع ثم أعد المحاولة.',
    en: 'The browser blocked notifications. Allow them in site settings and try again.',
  },
  'push.unsupported': { ar: 'هذا المتصفح لا يدعم الإشعارات.', en: 'This browser does not support notifications.' },
  'push.notConfigured': {
    ar: 'الإشعارات غير مهيأة على الخادم (VAPID).',
    en: 'Notifications are not configured on the server (VAPID).',
  },
  'push.failed': { ar: 'تعذّر تفعيل الإشعارات.', en: 'Could not enable notifications.' },
  'push.disabled': { ar: 'تم إيقاف الإشعارات على هذا الجهاز.', en: 'Notifications turned off on this device.' },

  /* ── time ────────────────────────────────────────────────── */
  'time.now': { ar: 'الآن', en: 'just now' },
  'time.minutes': { ar: 'منذ {n} دقيقة', en: '{n} min ago' },
  'time.hours': { ar: 'منذ {n} ساعة', en: '{n}h ago' },
  'time.yesterday': { ar: 'أمس', en: 'yesterday' },
  'time.days': { ar: 'منذ {n} يوماً', en: '{n} days ago' },
  'time.months': { ar: 'منذ {n} شهراً', en: '{n} months ago' },
  'time.years': { ar: 'منذ {n} سنة', en: '{n} years ago' },
  'time.expired': { ar: 'انتهى', en: 'expired' },
  'time.inMinutes': { ar: 'خلال {n} دقيقة', en: 'in {n} min' },
  'time.inHours': { ar: 'خلال {n} ساعة', en: 'in {n}h' },
  'time.tomorrow': { ar: 'بكرة', en: 'tomorrow' },
  'time.inDays': { ar: 'خلال {n} يوم', en: 'in {n} days' },
} as const;

/**
 * The workspace's own strings plus every module namespace.
 *
 * Projects lives in its own file because it will outgrow this one — see ADR-7
 * in docs/QODO_PROJECTS_ARCHITECTURE.md. Merging here rather than at each call
 * site is what keeps `t('projects.title')` reading exactly like `t('common.save')`.
 */
const STRINGS = { ...CORE_STRINGS, ...PROJECT_STRINGS };

// The production module owns a larger, feature-local dictionary. Keep the
// workspace keys strict while allowing that one namespaced surface to resolve
// through its feature-local copy/fallback.
export type StringKey = keyof typeof STRINGS | `lp.${string}`;

interface I18nState {
  lang: Lang;
  dir: 'rtl' | 'ltr';
  setLang: (lang: Lang) => void;
  t: (key: StringKey, vars?: Record<string, string | number>) => string;
  /** Picks the right half of an `{ar, en}` pair — used for data, not UI chrome. */
  pick: (pair: { ar: string; en: string } | undefined | null) => string;
}

/** Both halves of a UI string — for search that should find a word in either language. */
export function stringPair(key: StringKey): { ar: string; en: string } {
  const entry = (STRINGS as Record<string, { ar: string; en: string } | undefined>)[key];
  return entry ?? { ar: '', en: '' };
}

const I18nContext = createContext<I18nState | null>(null);
const STORAGE_KEY = 'engosoft.lang';

function initialLang(): Lang {
  if (typeof window === 'undefined') return 'ar';
  const saved = window.localStorage.getItem(STORAGE_KEY);
  if (saved === 'ar' || saved === 'en') return saved;
  return navigator.language?.toLowerCase().startsWith('en') ? 'en' : 'ar';
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const dir = lang === 'ar' ? 'rtl' : 'ltr';

  // index.html ships lang="ar" dir="rtl"; keep the document in step so CSS
  // logical properties, text selection and the scrollbar all flip together.
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
  }, [lang, dir]);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* private mode — the choice just won't persist */
    }
  }, []);

  const value = useMemo<I18nState>(() => {
    const t = (key: StringKey, vars?: Record<string, string | number>) => {
      const entry = (STRINGS as Record<string, { ar: string; en: string } | undefined>)[key];
      let text: string = entry ? entry[lang] : learningProductionString(key, lang);
      if (vars) {
        for (const [name, replacement] of Object.entries(vars)) {
          text = text.replaceAll(`{${name}}`, String(replacement));
        }
      }
      return text;
    };
    return {
      lang,
      dir,
      setLang,
      t,
      pick: (pair) => (pair ? (lang === 'en' ? pair.en : pair.ar) : ''),
    };
  }, [lang, dir, setLang]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const context = useContext(I18nContext);
  if (!context) throw new Error('useI18n must be used inside <I18nProvider>');
  return context;
}
