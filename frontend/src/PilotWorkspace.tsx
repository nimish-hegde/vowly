import { useEffect, useRef, useState } from 'react';
import { WorkspaceCurrencySelect } from './components/WorkspaceCurrencySelect';
import type { WeddingWorkspace } from './types/vowly';

export interface WorkspaceRecord {
  workspace: WeddingWorkspace;
  version: number;
}

export interface PilotConnection {
  displayName: string;
  record: WorkspaceRecord;
  apply: (type: string, args: unknown[]) => Promise<WorkspaceRecord | null>;
}

type Account = { id: string; displayName: string };
type Bootstrap = { account: Account; record: WorkspaceRecord | null };
type Create = { name: string; currency: WeddingWorkspace['currency'] };
type Command = {
  workspaceId: string;
  version: number;
  operationId: string;
  action: { type: string; args: unknown[] };
};
type Pending = { kind: 'create'; body: Create } | { kind: 'action'; body: Command };
type SaveStatus = 'idle' | 'saving' | 'saved' | 'conflict' | 'reloaded' | 'failed';

const endpoint = '/api/pilot/workspace';
const sessionChannel = 'vowly-pilot-session';
const fieldClass = 'w-full rounded-xl border border-[#E5DED2] bg-white px-3 py-2 text-sm';
const buttonClass = 'rounded-lg bg-[#486755] px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50';

class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function request<T>(url: string, payload?: Create | Command): Promise<T> {
  const response = await fetch(url, {
    cache: 'no-store',
    credentials: 'same-origin',
    signal: AbortSignal.timeout(20_000),
    ...(payload && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new RequestError(response.status, typeof body?.error === 'string' ? body.error : 'Please try again.');
  }
  if (!body) throw new Error('The server did not confirm the save.');
  return body as T;
}

export function PilotAccountMenu({ displayName, openUp = false }: { displayName: string; openUp?: boolean }) {
  return (
    <details className="relative text-sm">
      <summary className="cursor-pointer rounded-lg border border-[#E5DED2] bg-white px-3 py-2 font-medium">Account</summary>
      <div className={`absolute right-0 z-30 w-44 rounded-lg border border-[#E5DED2] bg-white p-3 shadow-lg ${openUp ? 'bottom-full mb-1' : 'top-full mt-1'}`}>
        <p className="mb-2 break-words text-sm text-[#22201D]">{displayName}</p>
        <form action="/auth/logout" method="post" onSubmit={() => {
          if (typeof BroadcastChannel === 'undefined') return;
          const channel = new BroadcastChannel(sessionChannel);
          channel.postMessage('sign-out');
          channel.close();
        }}>
          <button className={buttonClass} type="submit">Sign out</button>
        </form>
      </div>
    </details>
  );
}

export function PilotWorkspace({ render }: { render: (pilot: PilotConnection) => React.ReactNode }) {
  const [data, setData] = useState<Bootstrap | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [validatingSession, setValidatingSession] = useState(false);
  const [status, setStatus] = useState<SaveStatus>('idle');
  const [message, setMessage] = useState('');
  const [name, setName] = useState('');
  const [currency, setCurrency] = useState<WeddingWorkspace['currency']>('CAD');
  const latest = useRef<Bootstrap | null>(null);
  const pending = useRef<Pending | null>(null);
  const completeAction = useRef<((record: WorkspaceRecord | null) => void) | null>(null);
  const saving = useRef(false);
  const loading = useRef(false);
  const checkingSession = useRef(false);

  const publish = (next: Bootstrap) => {
    latest.current = next;
    setData(next);
  };

  const endSession = () => {
    latest.current = null;
    setData(null);
    setSessionEnded(true);
    completeAction.current?.(null);
    completeAction.current = null;
  };

  const load = async (forConflict = false) => {
    if (loading.current) return;
    const conflict = forConflict ? pending.current : null;
    loading.current = true;
    setLoadFailed(false);
    try {
      const next = await request<Bootstrap>(endpoint);
      if (forConflict) {
        if (pending.current !== conflict) return;
        if (next.account.id !== latest.current?.account.id) {
          endSession();
          return;
        }
        if (conflict?.kind !== 'action' || next.record?.workspace.id !== conflict.body.workspaceId) {
          endSession();
          return;
        }
        pending.current = null;
        completeAction.current?.(null);
        completeAction.current = null;
        setMessage('');
        setStatus('reloaded');
      }
      publish(next);
    } catch (error) {
      if (error instanceof RequestError && [401, 403].includes(error.status)) {
        endSession();
      } else if (forConflict) {
        setMessage('Could not reload the saved workspace. Your pending change is still here.');
      } else {
        setLoadFailed(true);
      }
    } finally {
      loading.current = false;
    }
  };

  useEffect(() => {
    void load();
    const checkSession = async () => {
      const checked = latest.current;
      if (!checked || document.visibilityState !== 'visible' || checkingSession.current || loading.current) return;
      checkingSession.current = true;
      setValidatingSession(true);
      try {
        const verified = await request<Bootstrap>(endpoint);
        const current = latest.current;
        if (!current) return;
        if (verified.account.id !== current.account.id) {
          endSession();
        } else if (current.record && checked.record?.workspace.id === current.record.workspace.id &&
          verified.record?.workspace.id !== current.record.workspace.id) {
          endSession();
        } else if (!current.record && verified.record && !pending.current) {
          publish(verified);
        }
      } catch (error) {
        if (error instanceof RequestError && [401, 403].includes(error.status)) {
          endSession();
        }
      } finally {
        checkingSession.current = false;
        setValidatingSession(false);
      }
    };
    const revalidate = (event: PageTransitionEvent) => {
      if (event.persisted) void checkSession();
    };
    window.addEventListener('pageshow', revalidate);
    window.addEventListener('focus', checkSession);
    document.addEventListener('visibilitychange', checkSession);
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(sessionChannel);
    channel?.addEventListener('message', (event) => {
      if (event.data === 'sign-out') endSession();
    });
    return () => {
      window.removeEventListener('pageshow', revalidate);
      window.removeEventListener('focus', checkSession);
      document.removeEventListener('visibilitychange', checkSession);
      channel?.close();
    };
  }, []);

  useEffect(() => {
    if (status === 'idle' || status === 'saved') return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [status]);

  useEffect(() => {
    if (status !== 'saved') return;
    const timer = window.setTimeout(() => setStatus('idle'), 5_000);
    return () => window.clearTimeout(timer);
  }, [status]);

  const save = async (command: Pending) => {
    if (saving.current || checkingSession.current) return null;
    saving.current = true;
    pending.current = command;
    setStatus('saving');
    setMessage('');
    try {
      const { record } = await request<{ record: WorkspaceRecord }>(
        command.kind === 'create' ? endpoint : endpoint + '/actions',
        command.body,
      );
      if (!record?.workspace || !Number.isSafeInteger(record.version)) {
        throw new Error('The server did not confirm the save.');
      }
      if (!latest.current) return null;
      publish({ ...latest.current, record });
      pending.current = null;
      setStatus('saved');
      completeAction.current?.(record);
      completeAction.current = null;
      return record;
    } catch (error) {
      if (error instanceof RequestError && [401, 403].includes(error.status)) {
        endSession();
      } else {
        setStatus(error instanceof RequestError && error.status === 409 ? 'conflict' : 'failed');
        setMessage(error instanceof RequestError ? error.message : 'The server did not confirm the save. You can retry.');
      }
      return null;
    } finally {
      saving.current = false;
    }
  };

  const apply = (type: string, args: unknown[]) => {
    if (pending.current) {
      setMessage('Resolve the pending save before saving another change.');
      return Promise.resolve(null);
    }
    if (!data?.record || checkingSession.current) return Promise.resolve(null);
    const { workspace, version } = data.record;
    return new Promise<WorkspaceRecord | null>((resolve) => {
      completeAction.current = resolve;
      void save({
        kind: 'action',
        body: { workspaceId: workspace.id, version, operationId: crypto.randomUUID(), action: { type, args } },
      });
    });
  };

  if (sessionEnded) {
    return (
      <main className="mx-auto max-w-lg p-6">
        <h1 className="text-2xl font-semibold">Your session ended</h1>
        <p className="mt-2">Sign in again to open your saved workspace.</p>
        {pending.current && <p className="mt-2">A change was awaiting confirmation. Check the saved workspace after signing in.</p>}
        <a className="mt-4 inline-block underline" href="/">Return to sign-in</a>
      </main>
    );
  }
  if (!data) {
    return (
      <main className="mx-auto max-w-lg p-6">
        <h1 className="text-2xl font-semibold">Vowly</h1>
        <p role="status" className="mt-3">{loadFailed ? 'Could not load your workspace.' : 'Loading your workspace…'}</p>
        {loadFailed && <button type="button" className={buttonClass} onClick={() => void load()}>Retry</button>}
      </main>
    );
  }

  const notice = {
    idle: '',
    saving: 'Saving…',
    saved: 'Saved',
    conflict: 'Save conflict. Another edit was saved first.',
    reloaded: 'Latest saved version loaded. Review your edits and submit again when ready.',
    failed: 'Failed to save.',
  }[status];

  return (
    <>
      {status !== 'idle' && (
        <div role="status" className="fixed bottom-17 right-3 z-[80] max-w-[calc(100vw-1.5rem)] rounded-xl border border-[#E5DED2] bg-white px-3 py-2 text-sm shadow-lg lg:bottom-4">
          <p className="font-semibold">{notice}</p>
          {message && <p className="mt-1 text-xs">{message}</p>}
          {status === 'conflict' && (
            <button type="button" className="mt-1 underline" onClick={() => void load(true)}>Reload saved version</button>
          )}
          {status === 'failed' && pending.current && (
            <button type="button" className="mt-1 underline" disabled={validatingSession} onClick={() => pending.current && void save(pending.current)}>Retry save</button>
          )}
          {(status === 'failed' || status === 'conflict') && pending.current && (
            <button type="button" className="ml-3 mt-1 underline" onClick={() => {
              pending.current = null;
              completeAction.current?.(null);
              completeAction.current = null;
              setStatus('idle');
              setMessage('');
            }}>Clear pending save</button>
          )}
          {status === 'reloaded' && (
            <button type="button" className="mt-1 underline" onClick={() => setStatus('idle')}>Dismiss</button>
          )}
          {pending.current && status !== 'saving' && <p className="mt-1 text-xs">Pending changes are kept in this tab.</p>}
        </div>
      )}
      {data.record ? (
        <div inert={Boolean(pending.current) || validatingSession}>
          {render({ displayName: data.account.displayName, record: data.record, apply })}
        </div>
      ) : (
        <main className="mx-auto max-w-lg px-5 py-8">
          <header className="mb-8 flex items-center justify-between">
            <p className="font-editorial text-2xl font-semibold">Vowly</p>
            <PilotAccountMenu displayName={data.account.displayName} />
          </header>
          <h1 className="text-2xl font-semibold">Create your wedding workspace</h1>
          <p className="mt-2 text-sm text-[#6B655C]">Start with a name and currency. Add events, vendors and a budget when you’re ready.</p>
          <form className="mt-5 space-y-4" onSubmit={(event) => {
            event.preventDefault();
            if (!pending.current && name.trim()) void save({ kind: 'create', body: { name: name.trim(), currency } });
          }}>
            <fieldset disabled={Boolean(pending.current) || validatingSession} className="space-y-4">
              <label className="block">
                <span className="mb-1 block text-sm font-medium">Workspace name (required)</span>
                <input className={fieldClass} required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
              </label>
              <label className="block">
                <span className="mb-1 block text-sm font-medium">Workspace currency</span>
                <WorkspaceCurrencySelect className={fieldClass} value={currency} onChange={setCurrency} />
              </label>
              <button className={buttonClass} type="submit" disabled={!name.trim()}>Create workspace</button>
            </fieldset>
          </form>
        </main>
      )}
    </>
  );
}
