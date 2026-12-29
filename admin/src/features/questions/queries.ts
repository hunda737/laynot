import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { listCategories } from '@/api/categories';
import * as api from '@/api/questions';
import type { Category, WorkflowAction } from '@/api/types';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';
import { ACTION_DONE } from './workflow';

export function useCategories() {
  return useQuery({ queryKey: ['categories'], queryFn: listCategories, staleTime: 60_000 });
}

export function categoryName(categories: Category[] | undefined, id: string): string {
  return categories?.find((c) => c.id === id)?.name.en ?? id;
}

/** What a duel or a live room was about: a category, or a mix. */
export const topicName = (categories: Category[] | undefined, id: string) => (id === 'mixed' ? 'Mixed' : categoryName(categories, id));

/** Anything that changes a question can change lists, tab counts and the detail page. */
export function invalidateQuestions(qc: QueryClient, id?: string) {
  void qc.invalidateQueries({ queryKey: ['questions'] });
  void qc.invalidateQueries({ queryKey: ['question-counts'] });
  void qc.invalidateQueries({ queryKey: id ? ['question', id] : ['question'] });
  void qc.invalidateQueries({ queryKey: ['reports'] });
  // Which pools a question is in, what a pool can play, and what Topic Play has left all follow the questions.
  void qc.invalidateQueries({ queryKey: ['live-pools'] });
  void qc.invalidateQueries({ queryKey: ['live-pool'] });
  void qc.invalidateQueries({ queryKey: ['live-pool-questions'] });
  void qc.invalidateQueries({ queryKey: ['categories'] });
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
