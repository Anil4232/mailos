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
  RefreshCw,
  ShieldAlert,
  Sparkles,
  ExternalLink,
  Search,
  Clock,
  CheckCircle2,
  FileText,
  Mail,
  Check,
  XCircle,
  Layers,
  Bot,
  Send,
} from 'lucide-react';
import { supabase } from './lib/supabaseClient';
import { TriagedEmail } from './types/email';
import { LoginScreen } from './components/LoginScreen';

type ScopedEmail = TriagedEmail & {
  recipient_email?: string | null;
  message_id?: string | null;
};

type SidebarSection =
  | 'ALL'
  | 'URGENT'
  | 'REVERIFY'
  | 'DISCORD'
  | 'SHEETS';

type ExpandedPanel = 'summary' | 'raw' | null;

type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  matchedIds?: string[];
};

const INGEST_URL =
  import.meta.env.VITE_INGEST_FUNCTION_URL ||
  'https://vadawfvauihekuxkptmy.supabase.co/functions/v1/ingest-email';

const APPROVED_LEDGER_URL =
  import.meta.env.VITE_APPROVED_LEDGER_URL ||
  'https://docs.google.com/spreadsheets/d/1ZRnm1eVjcOtARuFydWonX7ZO4f7357YijdV2G-9pvlk/edit?gid=0#gid=0';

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
    .replace(/\u200a|\u200b|\u200c|\u200d|\ufeff|\u034f/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
};

const urgencyRank = (u?: string): number =>
  u === 'CRITICAL' ? 4 : u === 'HIGH' ? 3 : u === 'MEDIUM' ? 2 : 1;

const isRoutineReceipt = (e: ScopedEmail): boolean => {
  const haystack = `${e.subject || ''} ${e.summary || ''}`.toLowerCase();
  const receiptSignals = [
    'is successful',
    'payment successful',
    'txn. status : successful',
    'debited from account',
    'thank you for your payment',
    'order confirmed',
  ];
  const alertSignals = [
    'overdue',
    'declined',
    'failed',
    'suspended',
    'penalty',
    'unauthorized',
    'security alert',
    'action required',
  ];
  const hasReceipt = receiptSignals.some((s) => haystack.includes(s));
  const hasAlert = alertSignals.some((s) => haystack.includes(s));
  return hasReceipt && !hasAlert;
};

const isUrgentMail = (e: ScopedEmail): boolean => {
  if (isRoutineReceipt(e)) return false;
  return (
    urgencyRank(e.urgency_score) >= 3 ||
    e.action_tag === 'flag_VIP' ||
    e.category === 'VIP_Client'
  );
};

const isReverifyMail = (e: ScopedEmail): boolean =>
  e.status === 'pending_approval';

const isDiscordNotified = (e: ScopedEmail): boolean =>
  isUrgentMail(e) || e.status === 'approved';

const priorityScore = (e: ScopedEmail): number =>
  (isUrgentMail(e) ? 60 : 0) +
  urgencyRank(e.urgency_score) * 20 +
  (e.status === 'pending_approval' ? 80 : 0) +
  (e.action_tag === 'flag_VIP' ? 40 : e.action_tag === 'auto_draft' ? 15 : 0);

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [emails, setEmails] = useState<ScopedEmail[]>([]);
  const [openPanels, setOpenPanels] = useState<Record<string, ExpandedPanel>>(
    {}
  );
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [activeSection, setActiveSection] = useState<SidebarSection>('ALL');
  const [selectedGroup, setSelectedGroup] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentInput, setAgentInput] = useState('');
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: 'Hi! I am your MailOS AI Agent. Ask me to find specific emails, summarize urgent alerts, list pending approvals, or filter any sender/topic.',
    },
  ]);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [refreshing, setRefreshing] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const isDark = theme === 'dark';
  const userEmail = session?.user?.email ?? null;

  const normalizeEmails = useCallback(
    (rows: ScopedEmail[]): ScopedEmail[] =>
      rows
        .filter((row) => !(row.message_id || '').startsWith('sim-'))
        .map((row) => {
          const cleanedBody = cleanEmailText(row.body);
          const cleanedSummary =
            cleanEmailText(row.summary) ||
            (cleanedBody
              ? cleanedBody.slice(0, 260) +
                (cleanedBody.length > 260 ? '...' : '')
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

  const loadLiveEmails = useCallback(
    async (showSpinner = false) => {
      if (!userEmail) {
        setEmails([]);
        return;
      }
      if (showSpinner) setRefreshing(true);

      const { data, error } = await supabase
        .from('emails')
        .select('*')
        .eq('recipient_email', userEmail)
        .order('created_at', { ascending: false });

      if (showSpinner) setRefreshing(false);

      if (error) {
        setStatusBanner(`Could not load emails: ${error.message}`);
        return;
      }

      setEmails(normalizeEmails((data as ScopedEmail[]) || []));
    },
    [userEmail, normalizeEmails]
  );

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
    if (!session) {
      setEmails([]);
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
  }, [session, userEmail, loadLiveEmails]);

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

  const mailGroups = useMemo(() => {
    const counts = new Map<string, number>();
    emails.forEach((e) => {
      const cat = (e.category || 'General').trim();
      counts.set(cat, (counts.get(cat) || 0) + 1);
    });
    return Array.from(counts.entries());
  }, [emails]);

  const visibleEmails = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let base = emails;

    if (!q) {
      if (selectedGroup !== 'ALL') {
        base = emails.filter(
          (e) =>
            (e.category || 'General').trim().toLowerCase() ===
            selectedGroup.toLowerCase()
        );
      } else if (activeSection === 'URGENT') {
        base = urgentEmails;
      } else if (activeSection === 'REVERIFY') {
        base = reverifyEmails;
      } else if (activeSection === 'DISCORD') {
        base = discordEmails;
      } else if (activeSection === 'SHEETS') {
        base = approvedEmails;
      }
      return base;
    }

    return emails.filter(
      (e) =>
        (e.sender || '').toLowerCase().includes(q) ||
        (e.subject || '').toLowerCase().includes(q) ||
        (e.category || '').toLowerCase().includes(q) ||
        (e.summary || '').toLowerCase().includes(q) ||
        (e.body || '').toLowerCase().includes(q)
    );
  }, [
    emails,
    activeSection,
    selectedGroup,
    urgentEmails,
    reverifyEmails,
    discordEmails,
    approvedEmails,
    searchQuery,
  ]);

  const togglePanel = (id: string, panel: 'summary' | 'raw') => {
    setOpenPanels((prev) => ({
      ...prev,
      [id]: prev[id] === panel ? null : panel,
    }));
  };

  const handleAgentQuery = (rawPrompt?: string) => {
    const prompt = (rawPrompt ?? agentInput).trim();
    if (!prompt) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: prompt,
    };

    const q = prompt.toLowerCase();
    let matched: ScopedEmail[] = [];
    let replyText = '';

    if (q.includes('urgent') || q.includes('vip') || q.includes('alert')) {
      matched = urgentEmails;
      replyText =
        matched.length > 0
          ? `Found ${matched.length} urgent/VIP alert(s) in your inbox:`
          : 'Great news — you currently have 0 urgent or VIP alerts.';
    } else if (
      q.includes('pending') ||
      q.includes('approval') ||
      q.includes('review') ||
      q.includes('re-verif')
    ) {
      matched = reverifyEmails;
      replyText =
        matched.length > 0
          ? `You have ${matched.length} email(s) waiting for human approval:`
          : 'All caught up! No emails are waiting for approval.';
    } else if (
      q.includes('billing') ||
      q.includes('payment') ||
      q.includes('invoice') ||
      q.includes('recharge')
    ) {
      matched = emails.filter(
        (e) =>
          (e.category || '').toLowerCase() === 'billing' ||
          `${e.subject} ${e.summary}`.toLowerCase().includes('payment') ||
          `${e.subject} ${e.summary}`.toLowerCase().includes('invoice')
      );
      replyText = `Found ${matched.length} billing/payment email(s):`;
    } else if (q.includes('security') || q.includes('sign-in') || q.includes('code')) {
      matched = emails.filter(
        (e) =>
          (e.category || '').toLowerCase() === 'security' ||
          `${e.subject} ${e.summary}`.toLowerCase().includes('security')
      );
      replyText = `Found ${matched.length} security-related email(s):`;
    } else if (q.includes('summary') || q.includes('overview') || q.includes('status')) {
      matched = urgentEmails.length > 0 ? urgentEmails : emails.slice(0, 3);
      replyText = `Inbox Snapshot (${emails.length} total): ${urgentEmails.length} urgent alert(s), ${reverifyEmails.length} awaiting approval, ${approvedEmails.length} approved & logged to Sheets.`;
    } else {
      const stopWords = new Set([
        'find',
        'show',
        'me',
        'my',
        'all',
        'the',
        'mails',
        'emails',
        'email',
        'mail',
        'from',
        'about',
        'with',
        'for',
        'any',
      ]);
      const keywords = q
        .split(/\s+/)
        .filter((w) => w.length > 1 && !stopWords.has(w));

      matched = emails.filter((e) => {
        const blob =
          `${e.sender} ${e.subject} ${e.category} ${e.summary} ${e.body}`.toLowerCase();
        return keywords.length > 0 && keywords.some((kw) => blob.includes(kw));
      });

      replyText =
        matched.length > 0
          ? `Found ${matched.length} matching email(s) for "${prompt}":`
          : `I couldn't find any emails matching "${prompt}". Try searching by sender name, category (Billing, Security, Noise, Operations), or topic.`;
    }

    const botMsg: ChatMessage = {
      id: `a-${Date.now() + 1}`,
      role: 'assistant',
      text: replyText,
      matchedIds: matched.slice(0, 5).map((m) => m.id),
    };

    setChatMessages((prev) => [...prev, userMsg, botMsg]);
    if (!rawPrompt) setAgentInput('');
  };

  const handleUpdateStatus = async (
    id: string,
    newStatus: 'approved' | 'rejected'
  ) => {
    const targetEmail = emails.find((e) => e.id === id);
    const editedReply =
      draftEdits[id] !== undefined
        ? draftEdits[id]
        : targetEmail?.suggested_reply;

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

    if (!userEmail) return;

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
    setEmails([]);
    setSidebarOpen(false);
    setAgentOpen(false);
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

  if (!session) {
    return <LoginScreen onEnableOfflineDemo={() => {}} />;
  }

  const sectionTitleMap: Record<SidebarSection, string> = {
    ALL: 'Inbox Command Center',
    URGENT: 'Urgent Mails & Escalations',
    REVERIFY: 'Re-verification Queue',
    DISCORD: 'Discord Notification Feed',
    SHEETS: 'Google Sheets Ledger Review',
  };

  const activeHeaderTitle = searchQuery.trim()
    ? `Search Results for "${searchQuery.trim()}"`
    : selectedGroup !== 'ALL'
    ? `${selectedGroup} Mail Group`
    : sectionTitleMap[activeSection];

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
      {/* Left Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 z-40 bg-black/65 backdrop-blur-xs"
        />
      )}

      {/* Right AI Agent Backdrop */}
      {agentOpen && (
        <div
          onClick={() => setAgentOpen(false)}
          className="fixed inset-0 z-40 bg-black/65 backdrop-blur-xs"
        />
      )}

      {/* Left Slide-Over Sidebar */}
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
              const active =
                selectedGroup === 'ALL' && activeSection === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    setActiveSection(item.id);
                    setSelectedGroup('ALL');
                    setSearchQuery('');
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
              {(userEmail || 'MO').slice(0, 2)}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium truncate">{userEmail}</p>
              <p
                className={`text-[11px] ${
                  isDark ? 'text-purple-300/70' : 'text-purple-700'
                }`}
              >
                Connected Gmail Account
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

      {/* Right Slide-Over AI Agent Chatbot Drawer */}
      <aside
        className={`fixed top-0 right-0 z-50 h-full w-full sm:w-96 flex flex-col justify-between border-l transition-transform duration-200 ${
          agentOpen ? 'translate-x-0' : 'translate-x-full'
        } ${
          isDark
            ? 'bg-[#0c0a12] border-purple-900/50 text-zinc-100'
            : 'bg-white border-purple-200 text-zinc-900 shadow-2xl'
        }`}
      >
        <div
          className={`p-4 border-b flex items-center justify-between ${
            isDark ? 'border-purple-900/40' : 'border-purple-200/80'
          }`}
        >
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-purple-600/25 border border-purple-500/50 flex items-center justify-center text-purple-300">
              <Bot className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold">MailOS AI Agent</h2>
              <p
                className={`text-[11px] ${
                  isDark ? 'text-purple-300/70' : 'text-purple-700'
                }`}
              >
                Connected to {emails.length} inbox mails
              </p>
            </div>
          </div>
          <button
            onClick={() => setAgentOpen(false)}
            className={`p-1.5 rounded-lg transition ${
              isDark
                ? 'text-zinc-400 hover:text-white hover:bg-purple-950/50'
                : 'text-zinc-500 hover:text-zinc-900 hover:bg-purple-50'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Quick Prompts */}
        <div
          className={`px-4 py-2.5 border-b flex items-center gap-1.5 flex-wrap ${
            isDark ? 'border-purple-900/30 bg-[#09070e]' : 'border-purple-100 bg-purple-50/40'
          }`}
        >
          {['Inbox overview', 'Urgent alerts', 'Pending approvals', 'Billing mails'].map(
            (chip) => (
              <button
                key={chip}
                onClick={() => handleAgentQuery(chip)}
                className={`text-[11px] px-2.5 py-1 rounded-full border transition ${
                  isDark
                    ? 'bg-[#151122] border-purple-800/50 text-purple-200 hover:border-purple-500'
                    : 'bg-white border-purple-200 text-purple-800 hover:border-purple-400'
                }`}
              >
                {chip}
              </button>
            )
          )}
        </div>

        {/* Chat Messages */}
        <div className="flex-1 p-4 space-y-3 overflow-y-auto">
          {chatMessages.map((msg) => {
            const matchedRows = (msg.matchedIds || [])
              .map((id) => emails.find((e) => e.id === id))
              .filter(Boolean) as ScopedEmail[];

            return (
              <div
                key={msg.id}
                className={`flex flex-col ${
                  msg.role === 'user' ? 'items-end' : 'items-start'
                }`}
              >
                <div
                  className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-purple-600 text-white'
                      : isDark
                      ? 'bg-[#151122] border border-purple-900/40 text-zinc-200'
                      : 'bg-purple-50 border border-purple-200 text-zinc-800'
                  }`}
                >
                  {msg.text}
                </div>

                {matchedRows.length > 0 && (
                  <div className="w-full mt-2 space-y-1.5">
                    {matchedRows.map((m) => (
                      <button
                        key={m.id}
                        onClick={() => {
                          setSearchQuery(m.subject || m.sender || '');
                          setOpenPanels((prev) => ({
                            ...prev,
                            [m.id]: 'summary',
                          }));
                          setAgentOpen(false);
                        }}
                        className={`w-full text-left p-2.5 rounded-xl border text-xs transition ${
                          isDark
                            ? 'bg-[#110d1b] border-purple-800/50 hover:border-purple-400'
                            : 'bg-white border-purple-200 hover:border-purple-500'
                        }`}
                      >
                        <p className="font-semibold truncate">{m.subject}</p>
                        <p
                          className={`text-[11px] truncate ${
                            isDark ? 'text-purple-300/70' : 'text-purple-700'
                          }`}
                        >
                          {m.sender} • {m.category}
                        </p>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Chat Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleAgentQuery();
          }}
          className={`p-3 border-t flex items-center gap-2 ${
            isDark
              ? 'border-purple-900/40 bg-[#09070e]'
              : 'border-purple-200 bg-white'
          }`}
        >
          <input
            type="text"
            value={agentInput}
            onChange={(e) => setAgentInput(e.target.value)}
            placeholder="Ask AI Agent about your emails..."
            className={`flex-1 px-3.5 py-2 rounded-xl text-xs border outline-none transition ${
              isDark
                ? 'bg-[#13101d] border-purple-800/50 text-zinc-100 placeholder:text-zinc-500 focus:border-purple-500'
                : 'bg-zinc-50 border-zinc-200 text-zinc-900 placeholder:text-zinc-400 focus:border-purple-500'
            }`}
          />
          <button
            type="submit"
            className="p-2.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white transition"
            aria-label="Send message"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </form>
      </aside>

      {/* Top Bar */}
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

          <div className="flex items-center gap-2">
            <h1 className="text-sm sm:text-base font-semibold tracking-tight">
              {activeHeaderTitle}
            </h1>
            <span
              className={`hidden sm:inline-flex items-center text-[11px] font-medium px-2.5 py-0.5 rounded-full border ${
                isDark
                  ? 'bg-purple-950/60 border-purple-700/40 text-purple-300'
                  : 'bg-purple-50 border-purple-200 text-purple-700'
              }`}
            >
              {userEmail}
            </span>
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
            onClick={() => loadLiveEmails(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white shadow-sm transition"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`}
            />
            {refreshing ? 'Syncing...' : 'Refresh Inbox'}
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

      {/* Main Content */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 space-y-5">
        {/* Top Summary Strip */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <button
            onClick={() => {
              setActiveSection('ALL');
              setSelectedGroup('ALL');
              setSearchQuery('');
            }}
            className={`text-left p-4 rounded-2xl border transition ${
              isDark
                ? 'bg-[#0e0b16] border-purple-900/40 hover:border-purple-600/60'
                : 'bg-white border-purple-200/80 hover:border-purple-400 shadow-xs'
            }`}
          >
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Total Account Mails</span>
              <Inbox className="w-4 h-4 text-purple-400" />
            </div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-2xl font-bold">{emails.length}</span>
              <span
                className={`text-[11px] px-2 py-0.5 rounded-full ${
                  isDark
                    ? 'bg-purple-500/15 text-purple-300'
                    : 'bg-purple-100 text-purple-700'
                }`}
              >
                {mailGroups.length} groups
              </span>
            </div>
          </button>

          <button
            onClick={() => {
              setActiveSection('REVERIFY');
              setSelectedGroup('ALL');
              setSearchQuery('');
            }}
            className={`text-left p-4 rounded-2xl border transition ${
              isDark
                ? 'bg-[#0e0b16] border-amber-500/30 hover:border-amber-400/60'
                : 'bg-white border-amber-200 hover:border-amber-400 shadow-xs'
            }`}
          >
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Waiting Human Approval</span>
              <Clock className="w-4 h-4 text-amber-400" />
            </div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-2xl font-bold text-amber-400">
                {reverifyEmails.length}
              </span>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300">
                Needs review
              </span>
            </div>
          </button>

          <button
            onClick={() => {
              setActiveSection('URGENT');
              setSelectedGroup('ALL');
              setSearchQuery('');
            }}
            className={`text-left p-4 rounded-2xl border transition ${
              isDark
                ? 'bg-[#0e0b16] border-rose-500/30 hover:border-rose-400/60'
                : 'bg-white border-rose-200 hover:border-rose-400 shadow-xs'
            }`}
          >
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Urgent & VIP Alerts</span>
              <Flame className="w-4 h-4 text-rose-400" />
            </div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-2xl font-bold text-rose-400">
                {urgentEmails.length}
              </span>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300">
                Priority
              </span>
            </div>
          </button>

          <button
            onClick={() => {
              setActiveSection('SHEETS');
              setSelectedGroup('ALL');
              setSearchQuery('');
            }}
            className={`text-left p-4 rounded-2xl border transition ${
              isDark
                ? 'bg-[#0e0b16] border-emerald-500/30 hover:border-emerald-400/60'
                : 'bg-white border-emerald-200 hover:border-emerald-400 shadow-xs'
            }`}
          >
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Approved & Logged</span>
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-2xl font-bold text-emerald-400">
                {approvedEmails.length}
              </span>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300">
                Sheets synced
              </span>
            </div>
          </button>
        </section>

        {/* Primary Search Bar + AI Agent Button Right Beside It */}
        <section
          className={`p-3.5 rounded-2xl border flex flex-col sm:flex-row items-stretch sm:items-center gap-3 ${
            isDark
              ? 'bg-[#0e0b16] border-purple-700/50 shadow-lg shadow-purple-950/20'
              : 'bg-white border-purple-300 shadow-xs'
          }`}
        >
          <div className="relative flex-1">
            <Search
              className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 ${
                isDark ? 'text-purple-400' : 'text-purple-600'
              }`}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search any mail by sender, subject, category, or content..."
              className={`w-full pl-10 pr-16 py-2.5 rounded-xl text-xs sm:text-sm border outline-none transition ${
                isDark
                  ? 'bg-[#08060c] border-purple-900/50 text-zinc-100 placeholder:text-zinc-500 focus:border-purple-500'
                  : 'bg-zinc-50 border-purple-200 text-zinc-900 placeholder:text-zinc-400 focus:border-purple-500'
              }`}
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className={`absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-medium px-2 py-0.5 rounded-md ${
                  isDark
                    ? 'bg-purple-950 text-purple-300 hover:text-white'
                    : 'bg-purple-100 text-purple-800'
                }`}
              >
                Clear
              </button>
            )}
          </div>

          <button
            onClick={() => setAgentOpen(true)}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold bg-purple-600 hover:bg-purple-500 text-white shadow-md shadow-purple-950/40 transition shrink-0"
          >
            <Bot className="w-4 h-4" />
            AI Agent
          </button>
        </section>

        {/* Mails Organized Into Groups */}
        <section
          className={`p-3.5 rounded-2xl border flex items-center gap-2 flex-wrap ${
            isDark
              ? 'bg-[#0e0b16] border-purple-900/40'
              : 'bg-white border-purple-200/80 shadow-xs'
          }`}
        >
          <span
            className={`inline-flex items-center gap-1.5 text-xs font-semibold mr-1 ${
              isDark ? 'text-purple-300' : 'text-purple-800'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            Mail Groups:
          </span>

          <button
            onClick={() => {
              setActiveSection('ALL');
              setSelectedGroup('ALL');
              setSearchQuery('');
            }}
            className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition ${
              selectedGroup === 'ALL' &&
              activeSection === 'ALL' &&
              !searchQuery.trim()
                ? 'bg-purple-600 text-white border-purple-500'
                : isDark
                ? 'bg-[#151122] text-zinc-300 border-purple-900/40 hover:border-purple-600'
                : 'bg-purple-50 text-purple-900 border-purple-200 hover:border-purple-400'
            }`}
          >
            All ({emails.length})
          </button>

          {mailGroups.map(([groupName, count]) => {
            const active =
              !searchQuery.trim() &&
              selectedGroup.toLowerCase() === groupName.toLowerCase();
            return (
              <button
                key={groupName}
                onClick={() => {
                  setActiveSection('ALL');
                  setSelectedGroup(groupName);
                  setSearchQuery('');
                }}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition ${
                  active
                    ? 'bg-purple-600 text-white border-purple-500'
                    : isDark
                    ? 'bg-[#151122] text-zinc-300 border-purple-900/40 hover:border-purple-600'
                    : 'bg-zinc-50 text-zinc-700 border-zinc-200 hover:border-purple-400'
                }`}
              >
                {groupName} ({count})
              </button>
            );
          })}
        </section>

        {activeSection === 'SHEETS' && selectedGroup === 'ALL' && (
          <div
            className={`p-4 rounded-2xl border flex flex-wrap items-center justify-between gap-3 ${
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

        {/* Ordered Mails Header */}
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2.5">
            <span className="text-sm font-semibold">{activeHeaderTitle}</span>
            <span
              className={`text-xs font-semibold px-2.5 py-0.5 rounded-full ${
                isDark
                  ? 'bg-purple-500/20 text-purple-200'
                  : 'bg-purple-100 text-purple-700'
              }`}
            >
              {visibleEmails.length}
            </span>
          </div>
        </div>

        {/* Full-Width Horizontal Mail Bars */}
        <div className="space-y-3">
          {visibleEmails.length === 0 ? (
            <div
              className={`p-10 rounded-2xl border text-center text-xs ${
                isDark
                  ? 'bg-[#0e0b16] border-purple-900/40 text-zinc-400'
                  : 'bg-white border-purple-200/80 text-zinc-500'
              }`}
            >
              No emails found matching this filter.
            </div>
          ) : (
            visibleEmails.map((email) => {
              const activePanel = openPanels[email.id] || null;
              const timeLabel = email.created_at
                ? new Date(email.created_at).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : '';
              const entities = email.extracted_entities
                ? Object.entries(email.extracted_entities)
                : [];
              const currentDraft =
                draftEdits[email.id] !== undefined
                  ? draftEdits[email.id]
                  : email.suggested_reply || '';

              return (
                <div
                  key={email.id}
                  className={`w-full rounded-2xl border transition overflow-hidden ${
                    activePanel
                      ? isDark
                        ? 'bg-[#110d1b] border-purple-500/60 shadow-lg shadow-purple-950/30'
                        : 'bg-white border-purple-400 shadow-md'
                      : isDark
                      ? 'bg-[#0e0b16] border-purple-900/40 hover:border-purple-700/60'
                      : 'bg-white border-purple-200/80 hover:border-purple-300 shadow-xs'
                  }`}
                >
                  <div className="p-4 sm:px-5 flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap text-xs">
                        <span
                          className={`font-semibold truncate ${
                            isDark ? 'text-purple-200' : 'text-purple-900'
                          }`}
                        >
                          {email.sender}
                        </span>
                        {timeLabel && (
                          <span
                            className={`text-[11px] ${
                              isDark ? 'text-zinc-500' : 'text-zinc-400'
                            }`}
                          >
                            • {timeLabel}
                          </span>
                        )}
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
                          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400 font-medium">
                            <CheckCircle2 className="w-3 h-3" />
                            Approved
                          </span>
                        ) : email.status === 'rejected' ? (
                          <span className="inline-flex items-center gap-1 text-[11px] text-rose-400 font-medium">
                            <XCircle className="w-3 h-3" />
                            Rejected
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] text-amber-400 font-medium">
                            <Clock className="w-3 h-3" />
                            Pending
                          </span>
                        )}
                      </div>

                      <p className="text-sm font-semibold truncate">
                        {email.subject}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        onClick={() => togglePanel(email.id, 'raw')}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
                          activePanel === 'raw'
                            ? 'bg-purple-600 text-white border-purple-500'
                            : isDark
                            ? 'bg-[#171224] text-zinc-200 border-purple-800/50 hover:border-purple-500'
                            : 'bg-zinc-50 text-zinc-700 border-zinc-200 hover:border-purple-400'
                        }`}
                      >
                        <Mail className="w-3.5 h-3.5" />
                        Raw Mail
                      </button>

                      <button
                        onClick={() => togglePanel(email.id, 'summary')}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
                          activePanel === 'summary'
                            ? 'bg-purple-600 text-white border-purple-500'
                            : isDark
                            ? 'bg-purple-950/50 text-purple-200 border-purple-700/50 hover:border-purple-400'
                            : 'bg-purple-50 text-purple-800 border-purple-200 hover:border-purple-400'
                        }`}
                      >
                        <FileText className="w-3.5 h-3.5" />
                        AI Summary
                      </button>
                    </div>
                  </div>

                  {activePanel === 'raw' && (
                    <div
                      className={`px-5 py-4 border-t space-y-3 ${
                        isDark
                          ? 'bg-[#09070f] border-purple-900/40'
                          : 'bg-zinc-50/80 border-purple-100'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span
                          className={`text-xs font-semibold flex items-center gap-1.5 ${
                            isDark ? 'text-purple-300' : 'text-purple-800'
                          }`}
                        >
                          <Mail className="w-3.5 h-3.5" />
                          Raw Incoming Mail
                        </span>
                        <button
                          onClick={() => togglePanel(email.id, 'summary')}
                          className={`text-xs font-medium underline ${
                            isDark
                              ? 'text-purple-300 hover:text-purple-200'
                              : 'text-purple-700 hover:text-purple-900'
                          }`}
                        >
                          Switch to AI Summary →
                        </button>
                      </div>

                      <div
                        className={`p-4 rounded-xl border text-xs leading-relaxed whitespace-pre-line ${
                          isDark
                            ? 'bg-[#0e0b16] border-purple-900/40 text-zinc-200'
                            : 'bg-white border-zinc-200 text-zinc-800'
                        }`}
                      >
                        {email.body || 'No message body.'}
                      </div>
                    </div>
                  )}

                  {activePanel === 'summary' && (
                    <div
                      className={`px-5 py-4 border-t space-y-4 ${
                        isDark
                          ? 'bg-[#09070f] border-purple-900/40'
                          : 'bg-purple-50/40 border-purple-100'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span
                          className={`text-xs font-semibold flex items-center gap-1.5 ${
                            isDark ? 'text-purple-300' : 'text-purple-800'
                          }`}
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          AI Summary
                        </span>
                        <button
                          onClick={() => togglePanel(email.id, 'raw')}
                          className={`text-xs font-medium underline ${
                            isDark
                              ? 'text-zinc-400 hover:text-zinc-200'
                              : 'text-zinc-600 hover:text-zinc-900'
                          }`}
                        >
                          View Raw Mail →
                        </button>
                      </div>

                      <div
                        className={`p-4 rounded-xl border text-xs leading-relaxed ${
                          isDark
                            ? 'bg-[#0e0b16] border-purple-800/40 text-zinc-100'
                            : 'bg-white border-purple-200/80 text-zinc-800'
                        }`}
                      >
                        {email.summary}
                      </div>

                      {entities.length > 0 && (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                          {entities.map(([key, val]) => (
                            <div
                              key={key}
                              className={`p-2.5 rounded-xl border ${
                                isDark
                                  ? 'bg-[#0e0b16] border-purple-900/40'
                                  : 'bg-white border-zinc-200'
                              }`}
                            >
                              <p
                                className={`text-[10px] uppercase tracking-wider ${
                                  isDark ? 'text-zinc-500' : 'text-zinc-400'
                                }`}
                              >
                                {key.replace(/_/g, ' ')}
                              </p>
                              <p className="text-xs font-semibold truncate mt-0.5">
                                {String(val)}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="space-y-2">
                        <label
                          className={`block text-[11px] font-medium ${
                            isDark ? 'text-zinc-400' : 'text-zinc-600'
                          }`}
                        >
                          Suggested Reply
                        </label>
                        <textarea
                          rows={2}
                          value={currentDraft}
                          onChange={(e) =>
                            setDraftEdits((prev) => ({
                              ...prev,
                              [email.id]: e.target.value,
                            }))
                          }
                          placeholder="Write or refine reply before approving..."
                          className={`w-full p-3 rounded-xl text-xs border outline-none transition ${
                            isDark
                              ? 'bg-[#0e0b16] border-purple-900/40 text-zinc-100 focus:border-purple-500'
                              : 'bg-white border-zinc-200 text-zinc-900 focus:border-purple-500'
                          }`}
                        />

                        <div className="flex items-center justify-end gap-2 pt-1">
                          <button
                            onClick={() =>
                              handleUpdateStatus(email.id, 'rejected')
                            }
                            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition ${
                              isDark
                                ? 'bg-rose-950/40 hover:bg-rose-950/70 text-rose-300 border-rose-500/30'
                                : 'bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-200'
                            }`}
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Reject
                          </button>
                          <button
                            onClick={() =>
                              handleUpdateStatus(email.id, 'approved')
                            }
                            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Approve & Execute
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </main>
    </div>
  );
}

export default App;
