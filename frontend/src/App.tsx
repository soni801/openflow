import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Wallet } from 'lucide-react';
import { AuthView } from './components/AuthView';
import { DashboardShell } from './components/DashboardShell';
import { ApiError, type AuthUserResponse, api } from './lib/api';

export function App() {
  const queryClient = useQueryClient();

  const meQuery = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: async () => {
      try {
        return await api.getMe();
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          return null;
        }
        throw error;
      }
    },
    retry: false,
    staleTime: 60_000,
  });

  function handleAuthenticated(user: AuthUserResponse) {
    queryClient.setQueryData(['auth', 'me'], user);
  }

  function handleSignedOut() {
    queryClient.setQueryData(['auth', 'me'], null);
    queryClient.removeQueries({ queryKey: ['tokens'] });
  }

  if (meQuery.isLoading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-950 text-slate-400">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
          <Wallet className="h-5 w-5" />
        </div>
        <div className="flex items-center gap-2 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
          <span>Loading OpenFlow…</span>
        </div>
      </div>
    );
  }

  const user = meQuery.data;
  if (!user) {
    return <AuthView onAuthenticated={handleAuthenticated} />;
  }

  return <DashboardShell user={user} onSignedOut={handleSignedOut} />;
}

export default App;
