import { Suspense, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { I18nProvider } from './lib/i18n';
import { WorkspaceProvider } from './lib/workspace';
import { ToastProvider } from './components/ui';
import { Shell } from './components/Shell';
import { LogoMark } from './components/Brand';
import { Login } from './pages/Login';
import { ResetPassword } from './pages/ResetPassword';
import { ForgotPassword } from './pages/ForgotPassword';
import { Join } from './pages/Join';
import { Launcher } from './pages/Launcher';
import { AppFrame } from './pages/AppFrame';
import { Tasks } from './pages/Tasks';
import { Management } from './pages/Management';
import { Events } from './pages/Events';
import { Elearning } from './pages/Elearning';
import { Users } from './pages/Users';
import { Profile } from './pages/Profile';
import { Settings } from './pages/Settings';
import { Mail } from './pages/Mail';
import { Calendar } from './pages/Calendar';
import { Book } from './pages/Book';
import { Prices } from './pages/Prices';
import { TeamCheckins } from './pages/TeamCheckins';
import { AssistantConversations } from './pages/AssistantConversations';
import { hrWorkspaceOnly } from '@shared/permissions';
import { lazyPage } from './lib/lazyPage';
import { AppErrorBoundary, PageErrorBoundary } from './components/PageErrorBoundary';

/**
 * Qodo Projects loads on demand.
 *
 * It is the largest module in the workspace and most people open the launcher,
 * their mail or their tasks without ever touching it — so it has no business in
 * the bundle everybody downloads at sign-in. The Gantt in particular must never
 * reach the main chunk. See §73 and ADR-6.
 */
const TrainingPlan = lazyPage(() => import('./pages/TrainingPlan').then((module) => ({ default: module.TrainingPlan })));
const SsoHandoff = lazyPage(() => import('./pages/SsoHandoff'));
const ProjectsList = lazyPage(() =>
  import('./pages/projects/ProjectsList').then((module) => ({ default: module.ProjectsList }))
);
const ProjectsPortfolio = lazyPage(() =>
  import('./pages/projects/ProjectsPortfolio').then((module) => ({ default: module.ProjectsPortfolio }))
);
const ProjectsSettings = lazyPage(() =>
  import('./pages/projects/ProjectsSettings').then((module) => ({ default: module.ProjectsSettings }))
);
const ProjectDetail = lazyPage(() =>
  import('./pages/projects/ProjectDetail').then((module) => ({ default: module.ProjectDetail }))
);
const ProjectOverview = lazyPage(() =>
  import('./pages/projects/tabs/ProjectOverview').then((module) => ({ default: module.ProjectOverview }))
);
const ProjectPhases = lazyPage(() =>
  import('./pages/projects/tabs/ProjectPhases').then((module) => ({ default: module.ProjectPhases }))
);
const ProjectTasks = lazyPage(() =>
  import('./pages/projects/tabs/ProjectTasks').then((module) => ({ default: module.ProjectTasks }))
);
const ProjectGantt = lazyPage(() =>
  import('./pages/projects/tabs/ProjectGantt').then((module) => ({ default: module.ProjectGantt }))
);
const ProjectIssues = lazyPage(() =>
  import('./pages/projects/tabs/ProjectIssues').then((module) => ({ default: module.ProjectIssues }))
);
const ProjectTimesheet = lazyPage(() =>
  import('./pages/projects/tabs/ProjectTimesheet').then((module) => ({ default: module.ProjectTimesheet }))
);
const ProjectBudget = lazyPage(() =>
  import('./pages/projects/tabs/ProjectBudget').then((module) => ({ default: module.ProjectBudget }))
);
const ProjectDocuments = lazyPage(() =>
  import('./pages/projects/tabs/ProjectDocuments').then((module) => ({ default: module.ProjectDocuments }))
);
const ProjectReports = lazyPage(() =>
  import('./pages/projects/tabs/ProjectReports').then((module) => ({ default: module.ProjectReports }))
);
const ProjectMembers = lazyPage(() =>
  import('./pages/projects/tabs/ProjectMembers').then((module) => ({ default: module.ProjectMembers }))
);
const ProjectActivity = lazyPage(() =>
  import('./pages/projects/tabs/ProjectActivity').then((module) => ({ default: module.ProjectActivity }))
);

/** Qodo Chat, on demand — its own module (src/chat/) that also ships standalone. */
const Chat = lazyPage(() => import('./pages/Chat').then((module) => ({ default: module.Chat })));

/**
 * HR V2, on demand. The module is large and most people never open it, so it
 * is its own set of chunks; the shell loads first and each area as it is
 * visited. See docs/HR_V2_ARCHITECTURE.md.
 */
const hrPage = <K extends string>(loader: () => Promise<Record<K, React.ComponentType>>, name: K) =>
  lazyPage(() => loader().then((module) => ({ default: module[name] })));
const HRLayout = hrPage(() => import('./features/hr/shell/HRLayout'), 'HRLayout');
const HRHome = hrPage(() => import('./features/hr/home/HRHome'), 'HRHome');
const RecruitmentLayout = hrPage(() => import('./features/hr/recruitment/RecruitmentLayout'), 'RecruitmentLayout');
const RecruitmentOverview = hrPage(() => import('./features/hr/recruitment/pages/RecruitmentOverview'), 'RecruitmentOverview');
const SendOffer = hrPage(() => import('./features/hr/recruitment/pages/SendOffer'), 'SendOffer');
const JobRequests = hrPage(() => import('./features/hr/recruitment/pages/JobRequests'), 'JobRequests');
const NewJobRequest = hrPage(() => import('./features/hr/recruitment/pages/NewJobRequest'), 'NewJobRequest');
const JobRequestDetail = hrPage(() => import('./features/hr/recruitment/pages/JobRequestDetail'), 'JobRequestDetail');
const ActiveHiring = hrPage(() => import('./features/hr/recruitment/pages/ActiveHiring'), 'ActiveHiring');
const OdooPublishedJobs = hrPage(() => import('./features/hr/recruitment/pages/OdooPublishedJobs'), 'OdooPublishedJobs');
const RecruitmentCapacity = hrPage(() => import('./features/hr/recruitment/pages/RecruitmentCapacity'), 'RecruitmentCapacity');
const RecruitmentKPI = hrPage(() => import('./features/hr/recruitment/pages/RecruitmentKPI'), 'RecruitmentKPI');
const RecruitmentRewards = hrPage(() => import('./features/hr/recruitment/pages/RecruitmentRewards'), 'RecruitmentRewards');
const PeopleDirectory = hrPage(() => import('./features/hr/people/PeopleDirectory'), 'PeopleDirectory');
const EmployeeProfile = hrPage(() => import('./features/hr/people/EmployeeProfile'), 'EmployeeProfile');
const AttendancePage = hrPage(() => import('./features/hr/attendance/AttendancePage'), 'AttendancePage');
const personnelPages = () => import('./features/hr/personnel/PersonnelPages');
const PersonnelLayout = hrPage(personnelPages, 'PersonnelLayout');
const PersonnelOverview = hrPage(personnelPages, 'PersonnelOverview');
const PersonnelRequests = hrPage(personnelPages, 'PersonnelRequests');
const PersonnelOnboarding = hrPage(personnelPages, 'PersonnelOnboarding');
const PersonnelLeave = hrPage(personnelPages, 'PersonnelLeave');
const PersonnelClearance = hrPage(personnelPages, 'PersonnelClearance');
const PayrollPage = hrPage(() => import('./features/hr/payroll/PayrollPage'), 'PayrollPage');
const PerformancePage = hrPage(() => import('./features/hr/performance/PerformancePage'), 'PerformancePage');
const OrganizationPage = hrPage(() => import('./features/hr/organization/OrganizationPage'), 'OrganizationPage');
const ReportsPage = hrPage(() => import('./features/hr/reports/ReportsPage'), 'ReportsPage');
const SettingsPage = hrPage(() => import('./features/hr/settings/SettingsPage'), 'SettingsPage');
const PublicNewEmployeeForm = hrPage(() => import('./features/hr/PublicNewEmployeeForm'), 'PublicNewEmployeeForm');

/**
 * E-Learning Production, also on demand — pdf.js and the review tools only
 * load for the people who open a lesson.
 */
const lpPage = <K extends string>(loader: () => Promise<Record<K, React.ComponentType>>, name: K) =>
  lazyPage(() => loader().then((module) => ({ default: module[name] })));
const LearningProductionLayout = lpPage(() => import('./pages/learning-production/Layout'), 'LearningProductionLayout');
const LpHome = lpPage(() => import('./pages/learning-production/Home'), 'Home');
const LpCourses = lpPage(() => import('./pages/learning-production/Courses'), 'Courses');
const LpNewRun = lpPage(() => import('./pages/learning-production/NewRun'), 'NewRun');
const LpTemplates = lpPage(() => import('./pages/learning-production/Templates'), 'Templates');
const LpGuide = lpPage(() => import('./pages/learning-production/Guide'), 'Guide');
const LpCourseWorkspace = lpPage(() => import('./pages/learning-production/CourseWorkspace'), 'CourseWorkspace');
const LpCourseSettings = lpPage(() => import('./pages/learning-production/course/CourseSettings'), 'CourseSettings');
const LpLessonWorkspace = lpPage(() => import('./pages/learning-production/LessonWorkspace'), 'LessonWorkspace');
const LpReports = lpPage(() => import('./pages/learning-production/Reports'), 'Reports');

/**
 * The course page used to be seven tabs; links to them (in notifications
 * already sent, and in bookmarks) land on the one page, keeping their query
 * — `plan?task=` becomes `?task=`, `qa?issue=` opens the QA drawer, and so on.
 */
function CourseTabRedirect({ panel }: { panel?: string }) {
  const { courseId = '' } = useParams();
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  if (panel) params.set('panel', panel);
  params.delete('view');
  const text = params.toString();
  return <Navigate to={`/learning-production/courses/${courseId}${text ? `?${text}` : ''}`} replace />;
}

export default function App() {
  return (
    <AppErrorBoundary>
      <BrowserRouter>
        <I18nProvider>
          <ToastProvider>
            <AuthProvider>
              <WorkspaceProvider>
                <PageErrorBoundary>
                  <Gate />
                </PageErrorBoundary>
              </WorkspaceProvider>
            </AuthProvider>
          </ToastProvider>
        </I18nProvider>
      </BrowserRouter>
    </AppErrorBoundary>
  );
}

/**
 * One decision point: signed out shows the login screen, signed in shows the
 * workspace. Routes are not rendered at all while signed out, so no page can
 * flash its shell before the redirect.
 */
function Gate() {
  const { user, loading } = useAuth();
  const location = useLocation();

  // Invite links are handed to people who have no account yet, so this screen
  // has to render before — and regardless of — the session check.
  if (location.pathname.startsWith('/join/')) {
    return (
      <Routes>
        <Route path="/join/:token" element={<Join />} />
      </Routes>
    );
  }

  // A booking page is for a customer, who will never have an account here. It
  // renders outside the shell entirely: no navigation, no launcher, nothing
  // that implies the visitor is inside the workspace — because they are not.
  if (location.pathname.startsWith('/book/')) {
    return (
      <Routes>
        <Route path="/book/manage/:token" element={<Book manage />} />
        <Route path="/book/:slug" element={<Book />} />
      </Routes>
    );
  }

  // The New Employee Form is opened by someone who has no account yet; like a
  // booking page it renders outside the shell and before the session check.
  if (location.pathname.startsWith('/hr-form/')) {
    return (
      <Routes>
        <Route path="/hr-form/:token" element={<Suspended><PublicNewEmployeeForm /></Suspended>} />
      </Routes>
    );
  }

  if (location.pathname === '/reset-password') return <ResetPassword />;
  if (location.pathname === '/forgot-password') return <ForgotPassword />;

  if (loading) return <Splash />;
  if (!user) return <Login />;

  // Single sign-on into a sibling app: signed in by now, outside the shell.
  if (location.pathname.startsWith('/sso/')) {
    return (
      <Routes>
        <Route path="/sso/:appId" element={<Suspended><SsoHandoff /></Suspended>} />
      </Routes>
    );
  }

  if (hrWorkspaceOnly(user) && location.pathname !== '/hr' && !location.pathname.startsWith('/hr/')) {
    return <Navigate to="/hr" replace />;
  }

  return (
    <Shell>
      <PageErrorBoundary>
        <Routes>
          <Route path="/" element={<Launcher />} />
          <Route path="/app/:appId" element={<AppFrame />} />
          <Route path="/tasks" element={<Tasks />} />
          {/* Qodo Projects. The route exists for everybody and the API is what
              refuses — the same choice the management desk makes below, and for
              the same reason: a bookmarked link that lands on the launcher with
              no explanation is worse than one that lands on a refusal. */}
          <Route
            path="/projects"
            element={
              <Suspense fallback={<Splash />}>
                <ProjectsList />
              </Suspense>
            }
          />
          <Route
            path="/projects/portfolio"
            element={
              <Suspense fallback={<Splash />}>
                <ProjectsPortfolio />
              </Suspense>
            }
          />
          <Route
            path="/projects/settings"
            element={
              <Suspense fallback={<Splash />}>
                <ProjectsSettings />
              </Suspense>
            }
          />
          {/* One project. The shell loads it once and the tabs render into it,
              so moving between Tasks and Phases is a route change rather than a
              reload of who you are and what you may do here. */}
          <Route
            path="/projects/:projectId"
            element={
              <Suspense fallback={<Splash />}>
                <ProjectDetail />
              </Suspense>
            }
          >
            <Route index element={<Suspended><ProjectOverview /></Suspended>} />
            <Route path="phases" element={<Suspended><ProjectPhases /></Suspended>} />
            <Route path="tasks" element={<Suspended><ProjectTasks /></Suspended>} />
            <Route path="gantt" element={<Suspended><ProjectGantt /></Suspended>} />
            <Route path="issues" element={<Suspended><ProjectIssues /></Suspended>} />
            <Route path="timesheet" element={<Suspended><ProjectTimesheet /></Suspended>} />
            <Route path="budget" element={<Suspended><ProjectBudget /></Suspended>} />
            <Route path="documents" element={<Suspended><ProjectDocuments /></Suspended>} />
            <Route path="reports" element={<Suspended><ProjectReports /></Suspended>} />
            <Route path="members" element={<Suspended><ProjectMembers /></Suspended>} />
            <Route path="activity" element={<Suspended><ProjectActivity /></Suspended>} />
          </Route>
          {/* E-Learning Production. Open to every session; the API decides what
              each person sees, the same choice Projects makes above. */}
          <Route path="/learning-production" element={<Suspended><LearningProductionLayout /></Suspended>}>
            <Route index element={<Suspended><LpHome /></Suspended>} />
            <Route path="courses" element={<Suspended><LpCourses /></Suspended>} />
            {/* The old course wizard became "new production run". */}
            <Route path="courses/new" element={<Navigate to="/learning-production/runs/new" replace />} />
            <Route path="runs/new" element={<Suspended><LpNewRun /></Suspended>} />
            <Route path="guide" element={<Suspended><LpGuide /></Suspended>} />
            <Route path="templates" element={<Suspended><LpTemplates /></Suspended>} />
            <Route path="courses/:courseId" element={<Suspended><LpCourseWorkspace /></Suspended>}>
              <Route path="settings" element={<Suspended><LpCourseSettings /></Suspended>} />
            </Route>
            {/* Links written for the old course tabs keep landing. */}
            <Route path="courses/:courseId/plan" element={<CourseTabRedirect />} />
            <Route path="courses/:courseId/curriculum" element={<CourseTabRedirect />} />
            <Route path="courses/:courseId/lessons" element={<CourseTabRedirect />} />
            <Route path="courses/:courseId/production" element={<CourseTabRedirect panel="matrix" />} />
            <Route path="courses/:courseId/assets" element={<CourseTabRedirect panel="matrix" />} />
            <Route path="courses/:courseId/qa" element={<CourseTabRedirect panel="qa" />} />
            <Route path="courses/:courseId/team" element={<CourseTabRedirect panel="team" />} />
            <Route path="courses/:courseId/files" element={<CourseTabRedirect panel="files" />} />
            <Route path="courses/:courseId/activity" element={<CourseTabRedirect panel="files" />} />
            <Route path="courses/:courseId/lessons/:lessonId" element={<Suspended><LpLessonWorkspace /></Suspended>} />
            <Route path="courses/:courseId/lessons/:lessonId/:stage" element={<Suspended><LpLessonWorkspace /></Suspended>} />
            {/* My Work and Reviews are one list on the front page now. */}
            <Route path="my-work" element={<Navigate to="/learning-production" replace />} />
            <Route path="reviews" element={<Navigate to="/learning-production" replace />} />
            <Route path="reports" element={<Suspended><LpReports /></Suspended>} />
          </Route>
          <Route path="/chat" element={<Suspended><Chat /></Suspended>} />
          <Route path="/mail" element={<Mail />} />
          <Route path="/calendar" element={<Calendar />} />
          <Route path="/offices" element={<Navigate to="/hr/organization?view=offices" replace />} />
          <Route path="/hr" element={<Suspended><HRLayout /></Suspended>}>
            <Route index element={<Suspended><HRHome /></Suspended>} />
            <Route path="recruitment" element={<Suspended><RecruitmentLayout /></Suspended>}>
              <Route index element={<Suspended><RecruitmentOverview /></Suspended>} />
              <Route path="offers" element={<Suspended><SendOffer /></Suspended>} />
              <Route path="requests" element={<Suspended><JobRequests /></Suspended>} />
              <Route path="requests/new" element={<Suspended><NewJobRequest /></Suspended>} />
              <Route path="requests/:id" element={<Suspended><JobRequestDetail /></Suspended>} />
              <Route path="hiring" element={<Suspended><ActiveHiring /></Suspended>} />
              <Route path="capacity" element={<Suspended><RecruitmentCapacity /></Suspended>} />
              <Route path="odoo-jobs" element={<Suspended><OdooPublishedJobs /></Suspended>} />
              <Route path="kpi" element={<Suspended><RecruitmentKPI /></Suspended>} />
              <Route path="rewards" element={<Suspended><RecruitmentRewards /></Suspended>} />
            </Route>
            <Route path="people" element={<Suspended><PeopleDirectory /></Suspended>} />
            <Route path="people/:employeeCode" element={<Suspended><EmployeeProfile /></Suspended>} />
            <Route path="attendance" element={<Suspended><AttendancePage /></Suspended>} />
            <Route path="personnel" element={<Suspended><PersonnelLayout /></Suspended>}>
              <Route index element={<Suspended><PersonnelOverview /></Suspended>} />
              <Route path="requests" element={<Suspended><PersonnelRequests /></Suspended>} />
              <Route path="onboarding" element={<Suspended><PersonnelOnboarding /></Suspended>} />
              <Route path="leave" element={<Suspended><PersonnelLeave /></Suspended>} />
              <Route path="clearance" element={<Suspended><PersonnelClearance /></Suspended>} />
            </Route>
            <Route path="payroll" element={<Suspended><PayrollPage /></Suspended>} />
            <Route path="performance" element={<Suspended><PerformancePage /></Suspended>} />
            <Route path="organization" element={<Suspended><OrganizationPage /></Suspended>} />
            <Route path="reports" element={<Suspended><ReportsPage /></Suspended>} />
            <Route path="settings" element={<Suspended><SettingsPage /></Suspended>} />
            <Route path="employees/:employeeCode" element={<LegacyEmployeeRedirect />} />
            <Route path="*" element={<Navigate to="/hr" replace />} />
          </Route>
          <Route path="/prices" element={<Prices />} />
          <Route path="/checkins" element={<TeamCheckins />} />
          <Route path="/assistant-conversations" element={<AssistantConversations />} />
          {/* The route exists for everybody; the API is what refuses. Hiding it
              from the router instead would mean a bookmarked link lands on the
              launcher with no explanation. */}
          <Route path="/management" element={<Management />} />
          <Route path="/events" element={<Events />} />
          <Route path="/events/plan" element={<Suspended><TrainingPlan /></Suspended>} />
          <Route path="/elearning" element={<Elearning />} />
          <Route path="/users" element={<Users />} />
          {/* Reachable by anybody who can see the person at all — the endpoints
              behind it are what decide how much of them is shown. */}
          <Route path="/people/:id" element={<Profile />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </PageErrorBoundary>
    </Shell>
  );
}

/** `/hr/employees/:code` was the old profile address; it lives under People now. */
function LegacyEmployeeRedirect() {
  const { employeeCode = '' } = useParams();
  return <Navigate to={`/hr/people/${encodeURIComponent(employeeCode)}`} replace />;
}

/**
 * A tab's loading frame.
 *
 * Deliberately not `<Splash />` — that is the full-screen Brand Blue sign-in splash,
 * and showing it while a tab chunk arrives would make switching tabs look like
 * signing out and back in.
 */
function Suspended({ children }: { children: ReactNode }) {
  // Its own error boundary too, so a tab that fails replaces only that tab's
  // content and the module's own navigation around it stays usable.
  return (
    <PageErrorBoundary>
      <Suspense
        fallback={
          <div className="card grid place-items-center py-16">
            <span className="h-5 w-5 animate-spin rounded-full border-2 border-surface-line border-t-brand-500" />
          </div>
        }
      >
        {children}
      </Suspense>
    </PageErrorBoundary>
  );
}

function Splash() {
  return (
    <div className="grid min-h-[100dvh] place-items-center bg-brand-500">
      <div className="flex flex-col items-center gap-4">
        <LogoMark size={64} tone="white" className="animate-pop-in" />
        <span className="h-1 w-24 overflow-hidden rounded-full bg-white/15">
          <span className="skeleton block h-full w-full !bg-white" />
        </span>
      </div>
    </div>
  );
}
