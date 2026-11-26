import { useMutation, useQueryClient } from '@tanstack/react-query';
import { resolveReport } from '@/api/reports';
import type { QuestionDetail, Report, ReportList } from '@/api/types';
import { useToast } from '@/components/Toast';
import { friendlyMessage, isApiError } from '@/lib/errors';

interface Vars {
  report: Report;
  status: 'resolved' | 'dismissed';
}

/**
 * Resolve or dismiss a report. The row updates at once and rolls back if the server refuses.
 * It works on both the reports list and the open-reports panel of a question's detail page.
 */
export function useResolveReport() {
  const qc = useQueryClient();
  const toast = useToast();

  return useMutation({
    mutationFn: ({ report, status }: Vars) => resolveReport(report.id, status),

    onMutate: async ({ report, status }) => {
      await qc.cancelQueries({ queryKey: ['reports'] });
      await qc.cancelQueries({ queryKey: ['question', report.questionId] });

      const lists = qc.getQueriesData<ReportList>({ queryKey: ['reports'] });
      const detail = qc.getQueryData<QuestionDetail>(['question', report.questionId]);

      // Keep the row where it is, with its new status.
      for (const [key, data] of lists) {
        if (!data) continue;
        qc.setQueryData<ReportList>(key, { ...data, reports: data.reports.map((r) => (r.id === report.id ? { ...r, status } : r)) });
      }
      // The detail page lists open reports only, so the report leaves it.
      if (detail) {
        qc.setQueryData<QuestionDetail>(['question', report.questionId], { ...detail, reports: detail.reports.filter((r) => r.id !== report.id) });
      }
      return { lists, detail };
    },

    onError: (err, { report }, ctx) => {
      ctx?.lists.forEach(([key, data]) => qc.setQueryData(key, data));
      if (ctx?.detail) qc.setQueryData(['question', report.questionId], ctx.detail);
      if (isApiError(err, 'not_found')) {
        toast.error('Someone else already handled that report.');
        void qc.invalidateQueries({ queryKey: ['reports'] });
      } else {
        toast.error(friendlyMessage(err));
      }
    },

    onSuccess: (_d, { status }) => {
      toast.success(status === 'resolved' ? 'Report resolved' : 'Report dismissed');
    },

    onSettled: (_d, _e, { report }) => {
      // Lists stay as they are so the row can be seen changing. They refresh next time they load.
      void qc.invalidateQueries({ queryKey: ['reports'], refetchType: 'none' });
      void qc.invalidateQueries({ queryKey: ['question', report.questionId] });
      void qc.invalidateQueries({ queryKey: ['questions'] });
    },
  });
}
