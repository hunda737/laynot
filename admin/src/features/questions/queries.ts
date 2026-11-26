import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import * as authApi from '@/api/auth';
import * as api from '@/api/questions';
import type { Category, WorkflowAction } from '@/api/types';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';
import { ACTION_DONE } from './workflow';

export function useCategories() {
  return useQuery({ queryKey: ['categories'], queryFn: authApi.categories, staleTime: Infinity });
}

export function categoryName(categories: Category[] | undefined, id: string): string {
  return categories?.find((c) => c.id === id)?.name.en ?? id;
}

/** Anything that changes a question can change lists, tab counts and the detail page. */
export function invalidateQuestions(qc: QueryClient, id?: string) {
  void qc.invalidateQueries({ queryKey: ['questions'] });
  void qc.invalidateQueries({ queryKey: ['question-counts'] });
  void qc.invalidateQueries({ queryKey: id ? ['question', id] : ['question'] });
  void qc.invalidateQueries({ queryKey: ['reports'] });
}

export function useQuestion(id: string | undefined) {
  return useQuery({
    queryKey: ['question', id],
    queryFn: () => api.getQuestion(id ?? ''),
    enabled: !!id,
  });
}

export function useTransition(id: string, opts: { onDone?: () => void } = {}) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: ({ action, note }: { action: WorkflowAction; note?: string }) => api.transitionQuestion(id, action, note),
    onSuccess: (_q, { action }) => {
      toast.success(`${id}: ${ACTION_DONE[action]}`);
      invalidateQuestions(qc, id);
      opts.onDone?.();
    },
    onError: (err) => {
      toast.error(friendlyMessage(err));
      // bad_status and similar mean the page is out of date.
      invalidateQuestions(qc, id);
    },
  });
}
