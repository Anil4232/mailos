import React, { useState, useEffect, useCallback, useMemo } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  LogOut,
  Play,
  ShieldAlert,
  WifiOff,
  Wifi,
  Sparkles,
  ExternalLink,
  AlertTriangle,
  Layers,
} from 'lucide-react';
import { supabase } from './lib/supabaseClient';
import { TriagedEmail } from './types/email';
import { mockEmails } from './data/mockEmails';
import { LoginScreen } from './components/LoginScreen';
import { MetricsBar } from './components/MetricsBar';
import { EmailQueue } from './components/EmailQueue';
import { ApprovalCard } from './components/ApprovalCard';

type ScopedEmail = TriagedEmail & {
  recipient_email?: string | null;
};

const INGEST_URL =
  import.meta.env.VITE_INGEST_FUNCTION_URL ||
  'https://vadawfvauihekuxkptmy.supabase.co/functions/v1/ingest-email';

const APPROVED_LEDGER_URL =
  import.meta.env.VITE_APPROVED_LEDGER_URL ||
  'https://docs.google.com/spreadsheets/d/1ZRnm1eVjcOtARuFydWonX7ZO4f7357YijdV2G-9pvlk/edit?gid=0#gid=0';

const urgencyRank = (urgency?: string): number => {
  switch ((urgency || '').toUpperCase()) {
    case 'CRITICAL':
      return 4;
    case 'HIGH':
      return 3;
    case 'MEDIUM':
      return 2;
    default:
      return 1;
  }
};

const isQuickAttention = (email: ScopedEmail): boolean => {
  const rank = urgencyRank(email.urgency_score);
  return (
    email.status === 'pending_approval' ||
    rank >= 3 ||
    email.action_tag === 'flag_VIP'
  );
};

const priorityScore = (email: ScopedEmail): number => {
  let score = urgencyRank(email.urgency_score) * 15;
  if (email.status === 'pending_approval') score += 100;
  if (email.action_tag === 'flag_VIP') score += 40;
  if (email.action_tag === 'auto_draft') score += 20;
  return score;
};

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [emails, setEmails] = useState<ScopedEmail[]>([]);
  const [selectedEmailId, setSelectedEmailId] = useState<string | null>(null);
  const [activeFilter, setActiveFilter] = useState<string>('ALL');
  const [isSafeFailMode, setIsSafeFailMode] = useState(false);
  const [simulatingBatch, setSimulatingBatch] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const userEmail = session?.user?.email ?? null;

  const sortByAttention = useCallback((rows: ScopedEmail[]) => {
    return [...rows].sort((a, b) => {
      const diff = priorityScore(b) - priorityScore(a);
      if (diff !== 0) return diff;
      return (
        new Date(b.created_at || 0).getTime() -
        new Date(a.created_at || 0).getTime()
      );
    });
  }, []);

  const loadLiveEmails = useCallback(async () => {
    if (!userEmail) {
      setEmails([]);
      return;
    }

    const { data, error } = await supabase
      .from('emails')
      .select('*')
      .eq('recipient_email', userEmail)
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Error fetching emails:', error);
      setStatusBanner(`Could not load emails: ${error.message}`);
      return;
    }

    const sorted = sortByAttention((data as ScopedEmail[]) || []);
    setEmails(sorted);
    setSelectedEmailId((prev) =>
      prev && sorted.some((item) => item.id === prev)
        ? prev
        : sorted[0]?.id ?? null
    );
  }, [userEmail, sortByAttention]);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setAuthChecking(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setAuthChecking(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session && !isSafeFailMode) {
      setEmails([]);
      setSelectedEmailId(null);
      return;
    }

    if (isSafeFailMode) {
      const scopedMocks: ScopedEmail[] = sortByAttention(
        mockEmails.map((m) => ({
          ...m,
          recipient_email: userEmail || 'demo@mailos.ai',
        }))
      );
      setEmails(scopedMocks);
      setSelectedEmailId(scopedMocks[0]?.id ?? null);
      return;
    }

    loadLiveEmails();

    const channel = supabase
      .channel(`emails-feed-${userEmail}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'emails',
        },
        () => {
          loadLiveEmails();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [session, userEmail, isSafeFailMode, loadLiveEmails, sortByAttention]);

  const quickAttentionEmails = useMemo(
    () => emails.filter(isQuickAttention),
    [emails]
  );

  const categories = useMemo(() => {
    const unique = new Set<string>();
    emails.forEach((e) => {
      if (e.category) unique.add(e.category);
    });
    return ['ALL', 'QUICK_ATTENTION', ...Array.from(unique)];
  }, [emails]);

  const filteredEmails = useMemo(() => {
    if (activeFilter === 'ALL') return emails;
    if (activeFilter === 'QUICK_ATTENTION') return quickAttentionEmails;
    return emails.filter(
      (e) => (e.category || '').toLowerCase() === activeFilter.toLowerCase()
    );
  }, [emails, activeFilter, quickAttentionEmails]);

  const handleSimulateBatch = async () => {
    const activeEmail = userEmail || 'demo@mailos.ai';
    setSimulatingBatch(true);
    setStatusBanner(null);

    const sampleIncoming = [
      {
        message_id: `sim-${Date.now()}-1`,
        recipient_email: activeEmail,
        sender: 'billing@cloudinfra.io',
        subject: 'Invoice #INV-9042 Overdue — Production Cluster Suspension Notice',
        body: 'Hi Team, Invoice #INV-9042 for $1,420.00 is 5 days past due. Please confirm payment today to avoid interruption.',
      },
      {
        message_id: `sim-${Date.now()}-2`,
        recipient_email: activeEmail,
        sender: 'priya.sharma@enterprise-client.com',
        subject: 'Enterprise Renewal & Seat Expansion (120 Seats)',
        body: 'Hello, we are ready to renew our annual contract and add 40 seats starting next month. Can you send the updated quote?',
      },
    ];

    try {
      if (isSafeFailMode) {
        const fallbackRows: ScopedEmail[] = sampleIncoming.map((item, idx) => ({
          id: `mock-${Date.now()}-${idx}`,
          created_at: new Date().toISOString(),
          recipient_email: activeEmail,
          sender: item.sender,
          subject: item.subject,
          body: item.body,
          category: idx === 0 ? 'Billing' : 'VIP_Client',
          urgency_score: idx === 0 ? 'CRITICAL' : 'HIGH',
          action_tag: idx === 0 ? 'flag_VIP' : 'auto_draft',
          status: 'pending_approval',
          summary:
            idx === 0
              ? 'Overdue production invoice requiring immediate billing escalation.'
              : 'High-value enterprise renewal and seat expansion request.',
          suggested_reply:
            idx === 0
              ? 'Hi Billing Team, thank you for the reminder. We are processing Invoice #INV-9042 today and will share confirmation shortly.'
              : 'Hi Priya, thank you for reaching out! We would be happy to prepare the updated quote for 120 seats and send it over today.',
          extracted_entities:
            idx === 0
              ? { invoice: 'INV-9042', amount: '$1,420.00' }
              : { seats: 120, client: 'enterprise-client.com' },
        }));
        setEmails((prev) => sortByAttention([...fallbackRows, ...prev]));
        setSelectedEmailId(fallbackRows[0].id);
      } else {
        for (const item of sampleIncoming) {
          const res = await fetch(INGEST_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(item),
          });
          if (!res.ok) {
            const errBody = await res.text();
            throw new Error(`Ingest failed (${res.status}): ${errBody}`);
          }
        }
        await loadLiveEmails();
      }
      setStatusBanner(
        'Simulated batch organized and Discord alert triggered for priority items.'
      );
    } catch (err) {
      setStatusBanner(
        err instanceof Error ? err.message : 'Failed to simulate batch.'
      );
    } finally {
      setSimulatingBatch(false);
    }
  };

  const handleUpdateStatus = async (
    id: string,
    newStatus: 'approved' | 'rejected',
    editedReply?: string
  ) => {
    const targetEmail = emails.find((e) => e.id === id);

    setEmails((prev) =>
      sortByAttention(
        prev.map((email) =>
          email.id === id
            ? {
                ...email,
                status: newStatus,
                suggested_reply: editedReply ?? email.suggested_reply,
              }
            : email
        )
      )
    );

    if (isSafeFailMode || !userEmail) return;

    const updatePayload: Record<string, string> = { status: newStatus };
    if (editedReply !== undefined) {
      updatePayload.suggested_reply = editedReply;
    }

    const { error } = await supabase
      .from('emails')
      .update(updatePayload)
      .eq('id', id)
      .eq('recipient_email', userEmail);

    if (error) {
      setStatusBanner(`Failed to update email status: ${error.message}`);
      loadLiveEmails();
      return;
    }

    if (newStatus === 'approved' && targetEmail) {
      fetch(INGEST_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event_type: 'approval_executed',
          recipient_email: userEmail,
          sender: targetEmail.sender,
          subject: targetEmail.subject,
          category: targetEmail.category,
          draft_reply: editedReply ?? targetEmail.suggested_reply,
        }),
      }).catch(() => {});
    }
  };

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    setSession(null);
    setIsSafeFailMode(false);
    setEmails([]);
    setSelectedEmailId(null);
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-200 flex items-center justify-center">
        <div className="flex items-center gap-3 text-sm text-slate-400">
          <Sparkles className="w-5 h-5 text-indigo-400 animate-pulse" />
          Organizing your MailOS workspace...
        </div>
      </div>
    );
  }

  if (!session && !isSafeFailMode) {
    return (
      <LoginScreen onEnableOfflineDemo={() => setIsSafeFailMode(true)} />
    );
  }

  const selectedEmail =
    filteredEmails.find((email) => email.id === selectedEmailId) ||
    filteredEmails[0] ||
    null;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <header className="border-b border-slate-800/80 bg-slate-900/70 backdrop-blur px-6 py-3.5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-indigo-600/20 border border-indigo-500/40 flex items-center justify-center text-indigo-400 font-bold">
            M
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-white flex items-center gap-2">
              MailOS
              <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                Autonomous Triage
              </span>
            </h1>
            <p className="text-xs text-slate-400">
              {userEmail || 'Offline Safe-Fail Demo'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <a
            href={APPROVED_LEDGER_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/40 transition"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Approved Ledger Sheet
          </a>

          <button
            onClick={handleSimulateBatch}
            disabled={simulatingBatch}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white transition"
          >
            <Play className="w-3.5 h-3.5" />
            {simulatingBatch ? 'Processing...' : 'Simulate Incoming Batch'}
          </button>

          <button
            onClick={() => setIsSafeFailMode((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border transition ${
              isSafeFailMode
                ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                : 'bg-slate-800/80 text-slate-300 border-slate-700 hover:bg-slate-800'
            }`}
          >
            {isSafeFailMode ? (
              <>
                <WifiOff className="w-3.5 h-3.5 text-amber-400" />
                Safe-Fail Demo Mode: ON
              </>
            ) : (
              <>
                <Wifi className="w-3.5 h-3.5 text-emerald-400" />
                Safe-Fail Demo Mode: OFF
              </>
            )}
          </button>

          <button
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-slate-800/80 hover:bg-slate-800 text-slate-300 border border-slate-700 transition"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </header>

      {statusBanner && (
        <div className="bg-indigo-950/60 border-b border-indigo-500/30 px-6 py-2 text-xs text-indigo-200 flex items-center justify-between">
          <span className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-indigo-400" />
            {statusBanner}
          </span>
          <button
            onClick={() => setStatusBanner(null)}
            className="text-indigo-300 hover:text-white underline"
          >
            Dismiss
          </button>
        </div>
      )}

      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-6 space-y-6">
        <MetricsBar emails={emails} />

        {quickAttentionEmails.length > 0 && (
          <section className="rounded-xl border border-amber-500/35 bg-amber-950/20 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-amber-300 text-sm font-semibold">
                <AlertTriangle className="w-4 h-4 text-amber-400" />
                Needs Quick Attention ({quickAttentionEmails.length})
              </div>
              <span className="text-xs text-amber-200/70">
                Prioritized automatically on sign-in
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {quickAttentionEmails.slice(0, 3).map((item) => (
                <button
                  key={item.id}
                  onClick={() => {
                    setActiveFilter('ALL');
                    setSelectedEmailId(item.id);
                  }}
                  className={`text-left p-3 rounded-lg border transition ${
                    selectedEmail?.id === item.id
                      ? 'bg-amber-500/15 border-amber-400/60'
                      : 'bg-slate-900/80 border-slate-800 hover:border-amber-500/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded bg-amber-500/20 text-amber-300">
                      {item.category || 'Priority'} • {item.action_tag || 'review'}
                    </span>
                  </div>
                  <p className="text-xs font-medium text-white truncate">
                    {item.subject}
                  </p>
                  <p className="text-[11px] text-slate-400 truncate mt-0.5">
                    {item.sender}
                  </p>
                </button>
              ))}
            </div>
          </section>
        )}

        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-400 mr-1">
            <Layers className="w-3.5 h-3.5" />
            Organized Views:
          </span>
          {categories.map((cat) => {
            const label =
              cat === 'ALL'
                ? `All (${emails.length})`
                : cat === 'QUICK_ATTENTION'
                ? `Quick Attention (${quickAttentionEmails.length})`
                : `${cat} (${
                    emails.filter(
                      (e) =>
                        (e.category || '').toLowerCase() === cat.toLowerCase()
                    ).length
                  })`;
            const isActive = activeFilter === cat;
            return (
              <button
                key={cat}
                onClick={() => setActiveFilter(cat)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
                  isActive
                    ? 'bg-indigo-600 text-white border-indigo-500'
                    : 'bg-slate-900/70 text-slate-300 border-slate-800 hover:border-slate-700'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-5">
            <EmailQueue
              emails={filteredEmails}
              selectedId={selectedEmail?.id ?? null}
              onSelect={(email) => setSelectedEmailId(email.id)}
            />
          </div>

          <div className="lg:col-span-7">
            <ApprovalCard
              email={selectedEmail}
              onApprove={(id, editedReply) =>
                handleUpdateStatus(id, 'approved', editedReply)
              }
              onReject={(id) => handleUpdateStatus(id, 'rejected')}
            />
          </div>
        </div>
      </main>
    </div>
  );
}

export default App;
