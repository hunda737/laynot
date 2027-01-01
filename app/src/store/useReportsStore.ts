import { create } from 'zustand';

/**
 * Questions reported since the app opened, so the same one does not offer the button again (on the
 * result page, say). Not saved: the server is what refuses a second open report.
 */
interface ReportsState {
  /** Keys are `userId:questionId`, so another account on this phone starts clean. */
  sent: Record<string, true>;
  markSent: (key: string) => void;
}

export const useReports = create<ReportsState>()((set) => ({
  sent: {},
  markSent: (key) => set((s) => ({ sent: { ...s.sent, [key]: true } })),
}));
