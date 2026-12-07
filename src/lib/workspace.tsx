import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { api } from "./api";
import { appToneMap, type AppTone } from "./appTones";
import { useNotificationCenter } from "./notificationCenter";
import { useNavigate } from "react-router-dom";
import { useAuth } from "./auth";
import { hrWorkspaceOnly } from '@shared/permissions';
import type {
  ActorMap,
  DirectoryUser,
  Notification,
  TaskCounts,
  WorkspaceApp,
} from "./types";

const NO_TASKS: TaskCounts = {
  mine: 0,
  overdue: 0,
  dueToday: 0,
  unanswered: 0,
  awaitingMyReview: 0,
  rework: 0,
  reworkTasks: [],
};

/**
 * Everything the chrome needs on every screen: the app registry (the launcher
 * grid and the switcher), the staff directory (assignee pickers) and the
 * notification bell. Loaded once per session instead of per page.
 */
interface WorkspaceState {
  apps: WorkspaceApp[];
  directory: DirectoryUser[];
  notifications: Notification[];
  /**
   * Live alerts waiting to be seen, newest first. A queue rather than a single
   * slot because two notifications arriving in the same poll used to mean the
   * second silently overwrote the first — the one case where the popup was
   * least excusable to lose, since a burst is exactly when things are busy.
   */
  incomingNotifications: Notification[];
  actors: ActorMap;
  unread: number;
  /** Open work on the signed-in person's plate — the nav badge reads this. */
  taskCounts: TaskCounts;
  loading: boolean;
  reloadApps: () => Promise<void>;
  reloadDirectory: () => Promise<void>;
  reloadNotifications: () => Promise<void>;
  reloadTaskCounts: () => Promise<void>;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  dismissIncomingNotification: (id: string) => void;
  showIncomingNotification: (notification: Notification) => void;
  appById: (id: string | null | undefined) => WorkspaceApp | undefined;
  /** The brand tone an app wears everywhere it appears (see appTones.ts). */
  appTone: (id: string | null | undefined) => AppTone;
  userById: (id: string | null | undefined) => DirectoryUser | undefined;
}

const WorkspaceContext = createContext<WorkspaceState | null>(null);

// Task counts are cheap and only matter on screen: a slow poll while visible,
// plus a refresh whenever a notification arrives.
const TASK_COUNTS_POLL_MS = 60_000;

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [apps, setApps] = useState<WorkspaceApp[]>([]);
  const [directory, setDirectory] = useState<DirectoryUser[]>([]);
  const [taskCounts, setTaskCounts] = useState<TaskCounts>(NO_TASKS);
  const [loading, setLoading] = useState(true);

  const reloadApps = useCallback(async () => {
    const { apps: list } = await api.get<{ apps: WorkspaceApp[] }>("/apps");
    setApps(list);
  }, []);

  const reloadDirectory = useCallback(async () => {
    const { users } = await api.get<{ users: DirectoryUser[] }>(
      "/auth/directory",
    );
    setDirectory(users);
  }, []);

  const reloadTaskCounts = useCallback(async () => {
    if (hrWorkspaceOnly(user)) { setTaskCounts(NO_TASKS); return; }
    setTaskCounts(await api.get<TaskCounts>("/tasks/counts"));
  }, [user]);

  // One notification center per browser (see notificationCenter.ts). A new
  // arrival also refreshes this tab's task counts, which is what most
  // notifications are about.
  const onArrival = useCallback(() => {
    if (document.visibilityState === "visible") reloadTaskCounts().catch(() => {});
  }, [reloadTaskCounts]);
  const center = useNotificationCenter(user?.id ?? null, onArrival);
  const reloadNotifications = center.reload;

  useEffect(() => {
    if (!user) {
      setApps([]);
      setDirectory([]);
      setTaskCounts(NO_TASKS);
      setLoading(false);
      return;
    }
    setLoading(true);
    Promise.allSettled([
      reloadApps(),
      reloadDirectory(),
      reloadTaskCounts(),
    ]).finally(() => setLoading(false));
  }, [
    user,
    reloadApps,
    reloadDirectory,
    reloadTaskCounts,
  ]);

  // Task counts: a slow poll while the tab is visible, and on coming back.
  useEffect(() => {
    if (!user) return;
    const refreshCounts = () => {
      if (document.visibilityState === "visible") reloadTaskCounts().catch(() => {});
    };
    const timer = setInterval(refreshCounts, TASK_COUNTS_POLL_MS);
    document.addEventListener("visibilitychange", refreshCounts);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshCounts);
    };
  }, [user, reloadTaskCounts]);

  // The service worker tells an open tab when its push was tapped (open the
  // link here instead of reloading the page) or arrived while this tab was in
  // front (refresh now; the pop-up comes from the center, not the phone).
  const navigate = useNavigate();
  const { markRead: centerMarkRead } = center;
  useEffect(() => {
    if (!user || !("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data || {};
      if (data.type === "notification-open") {
        if (data.id) centerMarkRead(String(data.id)).catch(() => {});
        if (typeof data.link === "string" && data.link.startsWith("/")) navigate(data.link);
      } else if (data.type === "notification-push") {
        reloadNotifications().catch(() => {});
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [user, navigate, centerMarkRead, reloadNotifications]);

  const toneById = useMemo(() => appToneMap(apps), [apps]);

  const value = useMemo<WorkspaceState>(
    () => ({
      apps,
      directory,
      notifications: center.notifications,
      incomingNotifications: center.incoming,
      actors: center.actors,
      unread: center.unread,
      taskCounts,
      loading,
      reloadApps,
      reloadDirectory,
      reloadNotifications,
      reloadTaskCounts,
      markRead: center.markRead,
      markAllRead: center.markAllRead,
      dismissIncomingNotification: center.dismiss,
      showIncomingNotification: center.show,
      appById: (id) => (id ? apps.find((a) => a.id === id) : undefined),
      appTone: (id) => (id && toneById.get(id)) || 'brand',
      userById: (id) => (id ? directory.find((u) => u.id === id) : undefined),
    }),
    [
      apps,
      toneById,
      directory,
      center,
      taskCounts,
      loading,
      reloadApps,
      reloadDirectory,
      reloadNotifications,
      reloadTaskCounts,
    ],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const context = useContext(WorkspaceContext);
  if (!context)
    throw new Error("useWorkspace must be used inside <WorkspaceProvider>");
  return context;
}
