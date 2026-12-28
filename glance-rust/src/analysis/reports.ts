import { invoke } from "@tauri-apps/api/core";

type Channel = "System" | "Application";
export type Severity = "serious" | "problem" | "minor";
export interface WindowsReport {
  key: string;
  title: string;
  summary: string;
  severity: Severity;
  category: string;
  meaning: string;
  advice: string;
  provider: string;
  eventId: number;
  channel: Channel;
  recordId: string;
  count: number;
  firstAtMs: number;
  lastAtMs: number;
  recentAtMs: number[];
  timelineAtMs?: number[];
}

export interface WindowsReports {
  reports: WindowsReport[];
  truncated: boolean;
  unavailableChannels: Channel[];
}

export interface StabilityScore { atMs: number; score: number }
export type WindowsTool = "eventViewer" | "reliability";
export const severityLabel = { serious: "Serious", problem: "Worth a look", minor: "Minor" };

export function readReports(hours: number) {
  return invoke<WindowsReports>("analysis_reports", { hours });
}

export function readStability(hours: number) {
  return invoke<StabilityScore[]>("analysis_stability", { hours });
}

export function readReportDetail({ channel, recordId }: WindowsReport) {
  return invoke<{ message: string | null }>("analysis_report_detail", { channel, recordId });
}

export function openWindowsTool(tool: WindowsTool) {
  return invoke("analysis_open_tool", { tool });
}
