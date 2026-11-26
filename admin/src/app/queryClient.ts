import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/errors';

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        // A 4xx will not fix itself. Only retry network and server errors.
        retry: (failures, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && failures < 2,
      },
    },
  });
}

export const queryClient = createQueryClient();
