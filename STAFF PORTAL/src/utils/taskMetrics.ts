/**
 * Shared task status and metric definitions used identically across Staff Dashboard and Task Queue.
 * Ensures hotel timezone awareness and prevents CANCELLED / DELETED records from inflating active metrics.
 */

export interface MetricTaskLike {
  status?: string;
  department?: string;
  completedAt?: number | null;
  isDeleted?: boolean;
}

export function normalizeTaskStatus(status?: string): string {
  return String(status || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
}

export function isTaskDeleted(task: MetricTaskLike): boolean {
  return Boolean(task.isDeleted) || normalizeTaskStatus(task.status) === 'DELETED';
}

export function isTaskPending(task: MetricTaskLike): boolean {
  if (isTaskDeleted(task)) return false;
  const s = normalizeTaskStatus(task.status);
  return ['PENDING', 'OFFERED', 'ACCEPTED', 'ASSIGNED'].includes(s);
}

export function isTaskEscalated(task: MetricTaskLike): boolean {
  if (isTaskDeleted(task)) return false;
  return normalizeTaskStatus(task.status) === 'ESCALATED';
}

export function isTaskInProgress(task: MetricTaskLike): boolean {
  if (isTaskDeleted(task)) return false;
  return normalizeTaskStatus(task.status) === 'IN_PROGRESS';
}

export function isTaskCompleted(task: MetricTaskLike): boolean {
  if (isTaskDeleted(task)) return false;
  return normalizeTaskStatus(task.status) === 'COMPLETED';
}

export function isTaskCancelled(task: MetricTaskLike): boolean {
  if (isTaskDeleted(task)) return false;
  return normalizeTaskStatus(task.status) === 'CANCELLED';
}

export function isTaskActive(task: MetricTaskLike): boolean {
  return isTaskPending(task) || isTaskEscalated(task) || isTaskInProgress(task);
}

export function getDateKeyInTimeZone(timestamp: number, timeZone = 'Asia/Kolkata'): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toISOString().slice(0, 10);
  }
}

export function isCompletedTodayInTimeZone(
  completedAt: number | null | undefined,
  timeZone = 'Asia/Kolkata',
  nowMs = Date.now()
): boolean {
  if (!completedAt) return false;
  return getDateKeyInTimeZone(completedAt, timeZone) === getDateKeyInTimeZone(nowMs, timeZone);
}

export interface TaskMetricSummary {
  totalDispatched: number;
  pending: number;
  escalated: number;
  inProgress: number;
  completedToday: number;
  totalCompleted: number;
  cancelled: number;
  activeQueue: number;
}

export function computeTaskMetrics(
  tasks: MetricTaskLike[],
  timeZone = 'Asia/Kolkata',
  nowMs = Date.now()
): TaskMetricSummary {
  let pending = 0;
  let escalated = 0;
  let inProgress = 0;
  let completedToday = 0;
  let totalCompleted = 0;
  let cancelled = 0;

  for (const t of tasks) {
    if (isTaskDeleted(t)) continue;
    if (isTaskPending(t)) {
      pending += 1;
    } else if (isTaskEscalated(t)) {
      escalated += 1;
    } else if (isTaskInProgress(t)) {
      inProgress += 1;
    } else if (isTaskCompleted(t)) {
      totalCompleted += 1;
      if (isCompletedTodayInTimeZone(t.completedAt, timeZone, nowMs)) {
        completedToday += 1;
      }
    } else if (isTaskCancelled(t)) {
      cancelled += 1;
    }
  }

  const activeQueue = pending + escalated + inProgress;
  // Total dispatched excludes deleted and cancelled tasks so activeQueue + totalCompleted === totalDispatched
  const totalDispatched = activeQueue + totalCompleted;

  return {
    totalDispatched,
    pending,
    escalated,
    inProgress,
    completedToday,
    totalCompleted,
    cancelled,
    activeQueue
  };
}
