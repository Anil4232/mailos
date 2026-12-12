import React, { useState, useEffect, useCallback, useMemo } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  Menu,
  X,
  Inbox,
  Flame,
  ShieldCheck,
  Bell,
  FileSpreadsheet,
  Sun,
  Moon,
  LogOut,
  Play,
  ShieldAlert,
  WifiOff,
  Wifi,
  Sparkles,
  ExternalLink,
  Search,
  ChevronRight,
  Clock,
  CheckCircle2,
} from 'lucide-react';
import { supabase } from './lib/supabaseClient';
import { TriagedEmail } from './types/email';
import { mockEmails } from './data/mockEmails';
import { LoginScreen } from './components/LoginScreen';
import { ApprovalCard } from './components/ApprovalCard';

type ScopedEmail = TriagedEmail & {
  recipient_email?: string | null;
};

type SidebarSection =
  | 'ALL'
  | 'URGENT'
  | 'REVERIFY'
  | 'DISCORD'
  | 'SHEETS';

const INGEST_URL =
  import.meta.env.VITE_INGEST_FUNCTION_URL ||
  'https://vadawfvauihekuxkptmy.supabase.co/functions/v1/ingest-email';

const APPROVED_LEDGER_URL =
  import.meta.env.VITE_APPROVED_LEDGER_URL ||
  'https://docs.google.com/spreadsheets/d/1ZRnm1eVjcOtARuFydWonX7ZO4f7357YijdV2G-9pvlk/edit?gid=0#gid=0';

/**
 * Strips Outlook/MSO conditional comments, raw HTML tags, tracking URLs,
 * and excessive whitespace so emails read as clean human text.
 */
const cleanEmailText = (raw?: string | null): string => {
  if (!raw) return '';
  return raw
    .replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<https?:\/\/[^>]+>/gi, '')
    .replace(/https?:\/\/c\.gle\/[^\s)]+/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\u200a|\u200b|\u200c|\u200d|\ufeff/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
};

const urgencyRank = (u?: string): number =>
  u === 'CRITICAL' ? 4 : u === 'HIGH' ? 3 : u === 'MEDIUM' ? 2 : 1;

const isUrgentMail = (e: ScopedEmail): boolean =>
  urgencyRank(e.urgency_score) >= 3 ||
  e.action_tag === 'flag_VIP' ||
  e.category === 'Billing' ||
  e.category === 'VIP_Client';

const isReverifyMail = (e: ScopedEmail): boolean =>
  e.status === 'pending_approval';

const isDiscordNotified = (e: ScopedEmail): boolean =>
  isUrgentMail(e) || e.status === 'approved';

const priorityScore = (e: ScopedEmail): number =>
  urgencyRank(e.urgency_score) * 20 +
  (e.status === 'pending_approval' ? 100 : 0) +
  (e.action_tag === 'flag_VIP' ? 40 : e.action_tag === 'auto_draft' ? 20 : 0);

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [emails, setEmails] = useState<ScopedEmail[]>([]);
  const [selectedEmailId, setSelectedEmailId] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<SidebarSection>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [isSafeFailMode, setIsSafeFailMode] = useState(false);
  const [simulatingBatch, setSimulatingBatch] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const isDark = theme === 'dark';
  const userEmail = session?.user?.email ?? null;

  const normalizeEmails = useCallback(
    (rows: ScopedEmail[]): ScopedEmail[] =>
      rows
        .map((row) => {
          const cleanedBody = cleanEmailText(row.body);
          const cleanedSummary =
            cleanEmailText(row.summary) ||
            (cleanedBody
              ? cleanedBody.slice(0, 220) + (cleanedBody.length > 220 ? '...' : '')
              : 'No summary available for this message.');
          return {
            ...row,
            body: cleanedBody || row.body,
            summary: cleanedSummary,
          };
        })
        .sort(
          (a, b) =>
            priorityScore(b) - priorityScore(a) ||
            new Date(b.created_at || 0).getTime() -
              new Date(a.created_at || 0).getTime()
        ),
    []
  );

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
      setStatusBanner(`Could not load emails: ${error.message}`);
      return;
    }

    const sorted = normalizeEmails((data as ScopedEmail[]) || []);
    setEmails(sorted);
    setSelectedEmailId((prev) =>
      prev && sorted.some((item) => item.id === prev)
        ? prev
        : sorted[0]?.id ?? null
    );
  }, [userEmail, normalizeEmails]);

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
      const scopedMocks = normalizeEmails(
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
        { event: '*', schema: 'public', table: 'emails' },
        () => loadLiveEmails()
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [session, userEmail, isSafeFailMode, loadLiveEmails, normalizeEmails]);

  const urgentEmails = useMemo(() => emails.filter(isUrgentMail), [emails]);
  const reverifyEmails = useMemo(() => emails.filter(isReverifyMail), [emails]);
  const discordEmails = useMemo(
    () => emails.filter(isDiscordNotified),
    [emails]
  );
  const approvedEmails = useMemo(
    () => emails.filter((e) => e.status === 'approved'),
    [emails]
  );

  const visibleEmails = useMemo(() => {
    let base = emails;
    if (activeSection === 'URGENT') base = urgentEmails;
    else if (activeSection === 'REVERIFY') base = reverifyEmails;
    else if (activeSection === 'DISCORD') base = discordEmails;
    else if (activeSection === 'SHEETS')
      base = approvedEmails.length > 0 ? approvedEmails : emails;

    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (e) =>
        (e.sender || '').toLowerCase().includes(q) ||
        (e.subject || '').toLowerCase().includes(q) ||
        (e.summary || '').toLowerCase().includes(q)
    );
  }, [
    emails,
    activeSection,
    urgentEmails,
    reverifyEmails,
    discordEmails,
    approvedEmails,
    searchQuery,
  ]);

  const handleSimulateBatch = async () => {
    const activeEmail = userEmail || 'demo@mailos.ai';
    setSimulatingBatch(true);
    setStatusBanner(null);

    const sampleIncoming = [
      {
        message_id: `sim-${Date.now()}-1`,
        recipient_email: activeEmail,
        sender: 'billing@apexinfra-vendors.in',
        subject: 'URGENT: Overdue Invoice #INV-8841 — ₹1,45,000 Penalty Notice',
        body: 'Invoice #INV-8841 for ₹1,45,000 is 6 days past due. Late fees apply today if settlement confirmation is not received.',
      },
      {
        message_id: `sim-${Date.now()}-2`,
        recipient_email: activeEmail,
        sender: 'ananya.rao@nexventures.io',
        subject: 'Strategic Partnership & Q1 Pilot — Call Tomorrow?',
        body: 'Hi team, we would love a 20-minute Q1 enterprise pilot alignment call tomorrow.',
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
          action_tag: idx === 0 ? 'log_sheet' : 'flag_VIP',
          status: 'pending_approval',
          summary:
            idx === 0
              ? 'Overdue vendor invoice of ₹1,45,000 (#INV-8841) risking immediate late penalty.'
              : 'VIP prospect requesting a 20-minute Q1 enterprise pilot alignment call.',
          suggested_reply:
            idx === 0
              ? 'Hi Finance Team, we are processing payment for Invoice #INV-8841 (₹1,45,000) today and will share the UTR reference shortly.'
              : 'Hi Ananya, thank you for reaching out! We would love to connect tomorrow for a 20-minute Q1 pilot alignment call.',
          extracted_entities: (idx === 0
            ? { invoice_id: 'INV-8841', amount_inr: '₹1,45,000', days_overdue: 6 }
            : { contact: 'Ananya Rao', topic: 'Q1 Enterprise Pilot' }) as Record<
            string,
            string | number
          >,
        }));
        setEmails((prev) => normalizeEmails([...fallbackRows, ...prev]));
        setSelectedEmailId(fallbackRows[0].id);
      } else {
        for (const item of sampleIncoming) {
          const res = await fetch(INGEST_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(item),
          });
          if (!res.ok) throw new Error(`Ingest failed (${res.status})`);
        }
        await loadLiveEmails();
      }
      setStatusBanner(
        'Batch triaged in priority order & Discord alert triggered.'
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
      normalizeEmails(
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

    const payload: Record<string, string> = { status: newStatus };
    if (editedReply !== undefined) payload.suggested_reply = editedReply;

    const { error } = await supabase
      .from('emails')
      .update(payload)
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
    setSidebarOpen(false);
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-[#07060b] text-zinc-200 flex items-center justify-center">
        <div className="flex items-center gap-3 text-sm text-purple-300">
          <Sparkles className="w-5 h-5 text-purple-400 animate-pulse" />
          Loading MailOS Command Center...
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
    visibleEmails.find((email) => email.id === selectedEmailId) ||
    visibleEmails[0] ||
    null;

  const sectionTitleMap: Record<SidebarSection, string> = {
    ALL: 'Inbox Command Center',
    URGENT: 'Urgent Mails & Escalations',
    REVERIFY: 'Re-verification Queue',
    DISCORD: 'Discord Notification Feed',
    SHEETS: 'Google Sheets Ledger Review',
  };

  const navItems: {
    id: SidebarSection;
    label: string;
    count: number;
    icon: React.ReactNode;
    badgeTone: string;
  }[] = [
    {
      id: 'ALL',
      label: 'All Ordered Mails',
      count: emails.length,
      icon: <Inbox className="w-4 h-4" />,
      badgeTone: isDark
        ? 'bg-purple-500/20 text-purple-200'
        : 'bg-purple-100 text-purple-700',
    },
    {
      id: 'URGENT',
      label: 'Urgent Mails',
      count: urgentEmails.length,
      icon: <Flame className="w-4 h-4" />,
      badgeTone: isDark
        ? 'bg-rose-500/20 text-rose-300'
        : 'bg-rose-100 text-rose-700',
    },
    {
      id: 'REVERIFY',
      label: 'Re-verification',
      count: reverifyEmails.length,
      icon: <ShieldCheck className="w-4 h-4" />,
      badgeTone: isDark
        ? 'bg-amber-500/20 text-amber-300'
        : 'bg-amber-100 text-amber-700',
    },
    {
      id: 'DISCORD',
      label: 'Discord Notifications',
      count: discordEmails.length,
      icon: <Bell className="w-4 h-4" />,
      badgeTone: isDark
        ? 'bg-fuchsia-500/20 text-fuchsia-300'
        : 'bg-fuchsia-100 text-fuchsia-700',
    },
    {
      id: 'SHEETS',
      label: 'Google Sheets Review',
      count: approvedEmails.length,
      icon: <FileSpreadsheet className="w-4 h-4" />,
      badgeTone: isDark
        ? 'bg-emerald-500/20 text-emerald-300'
        : 'bg-emerald-100 text-emerald-700',
    },
  ];

  return (
    <div
      className={`min-h-screen flex flex-col transition-colors duration-200 ${
        isDark
          ? 'bg-[#07060b] text-zinc-100'
          : 'bg-[#f6f5fa] text-zinc-900'
      }`}
    >
      {sidebarOpen && (
        <div
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 z-40 bg-black/65 backdrop-blur-xs"
        />
      )}

      <aside
        className={`fixed top-0 left-0 z-50 h-full w-76 flex flex-col justify-between border-r transition-transform duration-200 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        } ${
          isDark
            ? 'bg-[#0c0a12] border-purple-900/40 text-zinc-100'
            : 'bg-white border-purple-200/80 text-zinc-900 shadow-2xl'
        }`}
      >
        <div className="p-4 space-y-5 overflow-y-auto">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center font-bold border ${
                  isDark
                    ? 'bg-purple-600/25 border-purple-500/50 text-purple-300'
                    : 'bg-purple-100 border-purple-300 text-purple-700'
                }`}
              >
                <Sparkles className="w-4 h-4" />
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-bold tracking-tight">
                    MailOS
                  </span>
                  <span
                    className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                      isDark
                        ? 'bg-purple-600/30 text-purple-200'
                        : 'bg-purple-100 text-purple-700'
                    }`}
                  >
                    Triage
                  </span>
                </div>
                <p
                  className={`text-[11px] ${
                    isDark ? 'text-zinc-400' : 'text-zinc-500'
                  }`}
                >
                  Autonomous Inbox Studio
                </p>
              </div>
            </div>
            <button
              onClick={() => setSidebarOpen(false)}
              className={`p-1.5 rounded-lg transition ${
                isDark
                  ? 'text-zinc-400 hover:text-white hover:bg-purple-950/50'
                  : 'text-zinc-500 hover:text-zinc-900 hover:bg-purple-50'
              }`}
              aria-label="Close sidebar"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-1.5">
            <p
              className={`px-2 text-[10px] font-semibold uppercase tracking-widest ${
                isDark ? 'text-purple-300/60' : 'text-purple-800/60'
              }`}
            >
              Workspace & Review
            </p>
            {navItems.map((item) => {
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    setActiveSection(item.id);
                    setSidebarOpen(false);
                  }}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-medium transition ${
                    active
                      ? 'bg-purple-600 text-white shadow-md shadow-purple-950/50'
                      : isDark
                      ? 'text-zinc-300 hover:bg-purple-950/40 hover:text-white'
                      : 'text-zinc-700 hover:bg-purple-50 hover:text-purple-900'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    {item.icon}
                    {item.label}
                  </span>
                  <span
                    className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                      active ? 'bg-black/25 text-white' : item.badgeTone
                    }`}
                  >
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="space-y-1.5">
            <p
              className={`px-2 text-[10px] font-semibold uppercase tracking-widest ${
                isDark ? 'text-purple-300/60' : 'text-purple-800/60'
              }`}
            >
              External Ledger
            </p>
            <a
              href={APPROVED_LEDGER_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-medium border transition ${
                isDark
                  ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-300 hover:bg-emerald-950/50'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
              }`}
            >
              <span className="flex items-center gap-2">
                <FileSpreadsheet className="w-4 h-4" />
                Open Google Sheets Ledger
              </span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>

          <div className="space-y-1.5">
            <p
              className={`px-2 text-[10px] font-semibold uppercase tracking-widest ${
                isDark ? 'text-purple-300/60' : 'text-purple-800/60'
              }`}
            >
              Appearance
            </p>
            <div
              className={`grid grid-cols-2 gap-1.5 p-1 rounded-xl border ${
                isDark
                  ? 'bg-black/60 border-purple-900/40'
                  : 'bg-purple-50/80 border-purple-200'
              }`}
            >
              <button
                onClick={() => setTheme('light')}
                className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium transition ${
                  !isDark
                    ? 'bg-white text-purple-800 shadow-xs'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
                Light
              </button>
              <button
                onClick={() => setTheme('dark')}
                className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium transition ${
                  isDark
                    ? 'bg-purple-600 text-white shadow-xs'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
                Dark
              </button>
            </div>
          </div>
        </div>

        <div
          className={`p-4 border-t space-y-3 ${
            isDark
              ? 'border-purple-900/40 bg-[#09070e]'
              : 'border-purple-200/80 bg-purple-50/50'
          }`}
        >
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full bg-purple-600 text-white text-xs font-bold flex items-center justify-center uppercase">
              {(userEmail || 'DM').slice(0, 2)}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium truncate">
                {userEmail || 'demo@mailos.ai'}
              </p>
              <p
                className={`text-[11px] ${
                  isDark ? 'text-purple-300/70' : 'text-purple-700'
                }`}
              >
                {isSafeFailMode ? 'Safe-Fail Demo Mode' : 'Live Workspace'}
              </p>
            </div>
          </div>

          <button
            onClick={handleSignOut}
            className={`w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold border transition ${
              isDark
                ? 'bg-rose-950/40 hover:bg-rose-950/70 text-rose-300 border-rose-500/30'
                : 'bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-200'
            }`}
          >
            <LogOut className="w-3.5 h-3.5" />
            Log Out
          </button>
        </div>
      </aside>

      <header
        className={`sticky top-0 z-30 border-b backdrop-blur px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3 ${
          isDark
            ? 'bg-[#0b0911]/90 border-purple-900/40'
            : 'bg-white/90 border-purple-200/80'
        }`}
      >
        <div className="flex items-center gap-3">
          <button
            onClick={() => setSidebarOpen(true)}
            className={`p-2 rounded-xl border transition ${
              isDark
                ? 'bg-[#13101d] border-purple-800/50 text-purple-200 hover:bg-purple-950/60'
                : 'bg-purple-50 border-purple-200 text-purple-800 hover:bg-purple-100'
            }`}
            aria-label="Open menu"
          >
            <Menu className="w-4 h-4" />
          </button>

          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm sm:text-base font-semibold tracking-tight">
                {sectionTitleMap[activeSection]}
              </h1>
              <span
                className={`hidden sm:inline-flex items-center text-[11px] font-medium px-2.5 py-0.5 rounded-full border ${
                  isDark
                    ? 'bg-purple-950/60 border-purple-700/40 text-purple-300'
                    : 'bg-purple-50 border-purple-200 text-purple-700'
                }`}
              >
                {userEmail || 'Offline Demo'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => setTheme(isDark ? 'light' : 'dark')}
            className={`p-2 rounded-xl border transition ${
              isDark
                ? 'bg-[#13101d] border-purple-800/50 text-amber-300 hover:bg-purple-950/60'
                : 'bg-purple-50 border-purple-200 text-purple-800 hover:bg-purple-100'
            }`}
            title={
              isDark
                ? 'Switch to Light Mode'
                : 'Switch to Black & Purple Dark Mode'
            }
          >
            {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            onClick={handleSimulateBatch}
            disabled={simulatingBatch}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white shadow-sm transition"
          >
            <Play className="w-3.5 h-3.5" />
            {simulatingBatch ? 'Processing...' : 'Simulate Incoming Batch'}
          </button>

          <button
            onClick={() => setIsSafeFailMode((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium border transition ${
              isSafeFailMode
                ? isDark
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                  : 'bg-amber-50 text-amber-800 border-amber-300'
                : isDark
                ? 'bg-[#13101d] text-zinc-300 border-purple-800/40 hover:bg-purple-950/50'
                : 'bg-white text-zinc-700 border-zinc-200 hover:bg-zinc-50'
            }`}
          >
            {isSafeFailMode ? (
              <>
                <WifiOff className="w-3.5 h-3.5 text-amber-400" />
                Demo: ON
              </>
            ) : (
              <>
                <Wifi className="w-3.5 h-3.5 text-emerald-400" />
                Live Sync
              </>
            )}
          </button>
        </div>
      </header>

      {statusBanner && (
        <div
          className={`border-b px-6 py-2 text-xs flex items-center justify-between ${
            isDark
              ? 'bg-purple-950/50 border-purple-800/50 text-purple-200'
              : 'bg-purple-50 border-purple-200 text-purple-900'
          }`}
        >
          <span className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-purple-400" />
            {statusBanner}
          </span>
          <button
            onClick={() => setStatusBanner(null)}
            className="underline opacity-80 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-5">
        {activeSection === 'SHEETS' && (
          <div
            className={`mb-5 p-4 rounded-2xl border flex flex-wrap items-center justify-between gap-3 ${
              isDark
                ? 'bg-[#100d18] border-purple-800/40'
                : 'bg-white border-purple-200'
            }`}
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                <FileSpreadsheet className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-semibold">
                  Google Sheets Approved Audit Ledger ({approvedEmails.length}{' '}
                  Approved)
                </p>
                <p
                  className={`text-[11px] ${
                    isDark ? 'text-zinc-400' : 'text-zinc-500'
                  }`}
                >
                  Every approved email logs timestamp, sender, category, and
                  reply directly to your sheet.
                </p>
              </div>
            </div>
            <a
              href={APPROVED_LEDGER_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition"
            >
              Open Google Sheet
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section
            className={`lg:col-span-5 rounded-2xl border overflow-hidden ${
              isDark
                ? 'bg-[#0e0b16] border-purple-900/40'
                : 'bg-white border-purple-200/80 shadow-xs'
            }`}
          >
            <div
              className={`p-4 border-b space-y-3 ${
                isDark ? 'border-purple-900/40' : 'border-zinc-100'
              }`}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold">Ordered Mails</span>
                  <span
                    className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                      isDark
                        ? 'bg-purple-500/20 text-purple-200'
                        : 'bg-purple-100 text-purple-700'
                    }`}
                  >
                    {visibleEmails.length}
                  </span>
                </div>
                <span
                  className={`text-[11px] ${
                    isDark ? 'text-zinc-400' : 'text-zinc-500'
                  }`}
                >
                  Click any mail to inspect
                </span>
              </div>

              <div className="relative">
                <Search
                  className={`w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 ${
                    isDark ? 'text-zinc-500' : 'text-zinc-400'
                  }`}
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search sender, subject, or summary..."
                  className={`w-full pl-8 pr-3 py-2 rounded-xl text-xs border outline-none transition ${
                    isDark
                      ? 'bg-[#08060c] border-purple-900/40 text-zinc-100 placeholder:text-zinc-500 focus:border-purple-500'
                      : 'bg-zinc-50 border-zinc-200 text-zinc-900 placeholder:text-zinc-400 focus:border-purple-500'
                  }`}
                />
              </div>
            </div>

            <div className="divide-y divide-purple-900/20 max-h-[72vh] overflow-y-auto">
              {visibleEmails.length === 0 ? (
                <div className="p-8 text-center text-xs text-zinc-400">
                  No emails in this view yet.
                </div>
              ) : (
                visibleEmails.map((email) => {
                  const isSelected = selectedEmail?.id === email.id;
                  const timeLabel = email.created_at
                    ? new Date(email.created_at).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : '';

                  return (
                    <button
                      key={email.id}
                      onClick={() => setSelectedEmailId(email.id)}
                      className={`w-full text-left p-4 transition flex items-start justify-between gap-3 ${
                        isSelected
                          ? isDark
                            ? 'bg-purple-950/55 border-l-4 border-l-purple-500'
                            : 'bg-purple-50 border-l-4 border-l-purple-600'
                          : isDark
                          ? 'hover:bg-purple-950/25'
                          : 'hover:bg-zinc-50'
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 text-[11px]">
                          <span
                            className={`font-medium truncate ${
                              isDark ? 'text-purple-200' : 'text-purple-900'
                            }`}
                          >
                            {email.sender}
                          </span>
                          {timeLabel && (
                            <span
                              className={`shrink-0 ${
                                isDark ? 'text-zinc-500' : 'text-zinc-400'
                              }`}
                            >
                              • {timeLabel}
                            </span>
                          )}
                        </div>

                        <p className="text-xs font-semibold truncate">
                          {email.subject}
                        </p>

                        <p
                          className={`text-[11px] line-clamp-1 ${
                            isDark ? 'text-zinc-400' : 'text-zinc-500'
                          }`}
                        >
                          {email.summary}
                        </p>

                        <div className="pt-1 flex items-center gap-1.5 flex-wrap">
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-md ${
                              email.urgency_score === 'CRITICAL'
                                ? 'bg-rose-500/20 text-rose-300'
                                : email.urgency_score === 'HIGH'
                                ? 'bg-amber-500/20 text-amber-300'
                                : isDark
                                ? 'bg-purple-500/15 text-purple-300'
                                : 'bg-purple-100 text-purple-700'
                            }`}
                          >
                            {email.urgency_score || 'NORMAL'}
                          </span>
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-md ${
                              isDark
                                ? 'bg-zinc-800/90 text-zinc-300'
                                : 'bg-zinc-100 text-zinc-600'
                            }`}
                          >
                            {email.category || 'General'}
                          </span>
                          {email.status === 'approved' ? (
                            <span className="inline-flex items-center gap-1 text-[10px] text-emerald-400 font-medium">
                              <CheckCircle2 className="w-3 h-3" />
                              Approved
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[10px] text-amber-400 font-medium">
                              <Clock className="w-3 h-3" />
                              Pending
                            </span>
                          )}
                        </div>
                      </div>

                      <ChevronRight
                        className={`w-4 h-4 mt-1 shrink-0 ${
                          isSelected
                            ? 'text-purple-400'
                            : isDark
                            ? 'text-zinc-600'
                            : 'text-zinc-400'
                        }`}
                      />
                    </button>
                  );
                })
              )}
            </div>
          </section>

          <section className="lg:col-span-7">
            <ApprovalCard
              email={selectedEmail}
              onApprove={(id, editedReply) =>
                handleUpdateStatus(id, 'approved', editedReply)
              }
              onReject={(id) => handleUpdateStatus(id, 'rejected')}
            />
          </section>
        </div>
      </main>
    </div>
  );
}

export default App;
