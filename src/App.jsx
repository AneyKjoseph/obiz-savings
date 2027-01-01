import { useState, useEffect, useMemo } from 'react';
import { supabaseUrl as envSupabaseUrl, supabaseAnonKey as envSupabaseKey } from './supabaseClient';
import {
  Heart,
  ArrowDownLeft,
  ArrowUpRight,
  Search,
  Target,
  History,
  AlertCircle,
  X,
  Plus,
  Users,
  Database,
  LogOut,
  Phone,
  UserPlus,
  Calendar,
  Loader2,
  ShieldCheck
} from 'lucide-react';

const STORAGE_USER_KEY = 'togethersave_logged_in_user';

const PLAN_DENOMINATIONS = [10, 20, 50, 100, 200, 500, 1000, 2000];

const toDateString = (date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const addMonthsClamped = (date, months) => {
  const day = date.getDate();
  const result = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const lastDay = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
  result.setDate(Math.min(day, lastDay));
  return result;
};

const buildPlanPeriods = (frequency, startDate, endDate) => {
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return [];

  const periods = [];
  let cursor = new Date(start);
  let index = 1;
  while (cursor <= end) {
    let periodEnd;
    if (frequency === 'daily') {
      periodEnd = new Date(cursor);
    } else if (frequency === 'weekly') {
      periodEnd = new Date(cursor);
      periodEnd.setDate(periodEnd.getDate() + 6);
    } else {
      periodEnd = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
    }
    if (periodEnd > end) periodEnd = new Date(end);
    periods.push({
      index,
      start: toDateString(cursor),
      end: toDateString(periodEnd)
    });
    index += 1;
    if (frequency === 'daily') cursor.setDate(cursor.getDate() + 1);
    if (frequency === 'weekly') cursor.setDate(cursor.getDate() + 7);
    if (frequency === 'monthly') cursor = addMonthsClamped(cursor, 1);
  }
  return periods;
};

const distributePlanAmounts = (targetAmount, periodCount) => {
  const target = Math.max(10, Math.round(Number(targetAmount) / 10) * 10);
  const count = Math.max(1, Number(periodCount) || 1);
  const counts = Object.fromEntries(PLAN_DENOMINATIONS.map((amount) => [amount, 0]));

  const base = Math.floor(count / PLAN_DENOMINATIONS.length);
  PLAN_DENOMINATIONS.forEach((amount) => { counts[amount] = base; });
  let assigned = base * PLAN_DENOMINATIONS.length;
  const order = [200, 100, 500, 50, 1000, 20, 2000, 10];
  let remainderIndex = 0;
  while (assigned < count) {
    counts[order[remainderIndex % order.length]] += 1;
    assigned += 1;
    remainderIndex += 1;
  }

  let difference = target - PLAN_DENOMINATIONS.reduce((sum, amount) => sum + amount * counts[amount], 0);
  let guard = 0;
  while (difference !== 0 && guard < 10000) {
    guard += 1;
    let best = null;
    if (difference > 0) {
      let bestScore = Infinity;
      for (let lowIndex = 0; lowIndex < PLAN_DENOMINATIONS.length; lowIndex += 1) {
        for (let highIndex = lowIndex + 1; highIndex < PLAN_DENOMINATIONS.length; highIndex += 1) {
          const low = PLAN_DENOMINATIONS[lowIndex];
          const high = PLAN_DENOMINATIONS[highIndex];
          const delta = high - low;
          if (counts[low] > 0 && delta <= difference) {
            const score = (difference - delta) * 0.5 + Math.abs(counts[high] + 1 - (counts[low] - 1)) * 50;
            if (score < bestScore) { bestScore = score; best = { low, high, delta }; }
          }
        }
      }
    } else {
      let bestScore = Infinity;
      const absoluteDifference = Math.abs(difference);
      for (let highIndex = PLAN_DENOMINATIONS.length - 1; highIndex >= 0; highIndex -= 1) {
        for (let lowIndex = highIndex - 1; lowIndex >= 0; lowIndex -= 1) {
          const high = PLAN_DENOMINATIONS[highIndex];
          const low = PLAN_DENOMINATIONS[lowIndex];
          const delta = high - low;
          if (counts[high] > 0 && delta <= absoluteDifference) {
            const score = (absoluteDifference - delta) * 0.5 + Math.abs(counts[low] + 1 - (counts[high] - 1)) * 50;
            if (score < bestScore) { bestScore = score; best = { low, high, delta }; }
          }
        }
      }
    }
    if (!best) break;
    if (difference > 0) {
      counts[best.low] -= 1;
      counts[best.high] += 1;
      difference -= best.delta;
    } else {
      counts[best.high] -= 1;
      counts[best.low] += 1;
      difference += best.delta;
    }
  }

  const amounts = [];
  const remaining = { ...counts };
  while (amounts.length < count) {
    let added = false;
    for (const amount of PLAN_DENOMINATIONS) {
      if (remaining[amount] > 0) {
        amounts.push(amount);
        remaining[amount] -= 1;
        added = true;
      }
    }
    if (!added) break;
  }

  if (difference !== 0 && amounts.length > 0) {
    const lastIndex = amounts.length - 1;
    const adjusted = amounts[lastIndex] + difference;
    if (adjusted >= 10 && adjusted % 10 === 0) amounts[lastIndex] = adjusted;
  }
  return amounts;
};

export default function App() {
  const supabaseUrl = envSupabaseUrl?.replace(/\/$/, '') || '';
  const supabaseKey = envSupabaseKey || '';
  const dbConfigured = Boolean(supabaseUrl && supabaseKey);

  // Auth state (persisted in localStorage so user stays logged in)
  const [currentUser, setCurrentUser] = useState(() => {
    try {
      const savedUser = localStorage.getItem(STORAGE_USER_KEY);
      return savedUser ? JSON.parse(savedUser) : null;
    } catch {
      return null;
    }
  }); // { phone_number, full_name }
  const [authMode, setAuthMode] = useState('login'); // 'login' | 'register'
  const [authPhone, setAuthPhone] = useState('');
  const [authName, setAuthName] = useState('');
  const [authPin, setAuthPin] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState('');

  // App Data (100% fetched from Supabase — zero mocked data)
  const [goals, setGoals] = useState([]);
  const [selectedGoalId, setSelectedGoalId] = useState(null);
  const [members, setMembers] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [planEntries, setPlanEntries] = useState([]);
  const [planProgress, setPlanProgress] = useState([]);
  const [loadingData, setLoadingData] = useState(false);

  // Navigation & UI state
  const [activeTab, setActiveTab] = useState('overview'); // 'overview' | 'members' | 'transactions' | 'schema'
  const [toast, setToast] = useState(null);

  // Create Goal Modal
  const [showCreateGoal, setShowCreateGoal] = useState(false);
  const [newGoalTitle, setNewGoalTitle] = useState('');
  const [newGoalType, setNewGoalType] = useState('self'); // 'self' | 'grouped'
  const [newGoalFrequency, setNewGoalFrequency] = useState('daily'); // 'daily' | 'weekly' | 'monthly'
  const [newGoalAmount, setNewGoalAmount] = useState('');
  const [newGoalStartDate, setNewGoalStartDate] = useState(() => toDateString(new Date()));
  const [newGoalEndDate, setNewGoalEndDate] = useState(() => {
    const date = new Date();
    date.setDate(date.getDate() + 364);
    return toDateString(date);
  });

  // Add Member by Exact Phone Number
  const [searchPhone, setSearchPhone] = useState('');
  const [addMemberError, setAddMemberError] = useState('');
  const [addingMember, setAddingMember] = useState(false);

  // Transaction Modal (saving | withdraw | repay)
  const [txModalType, setTxModalType] = useState(null);
  const [txAmount, setTxAmount] = useState('');
  const [txNote, setTxNote] = useState('');
  const [txError, setTxError] = useState('');
  const [submittingTx, setSubmittingTx] = useState(false);
  const [planFilter, setPlanFilter] = useState('all'); // 'all' | 'completed' | 'not_completed'

  const showToast = (message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  };

  const formatINR = (val) => `₹${Number(val || 0).toLocaleString('en-IN')}`;

  // Helper for Supabase REST API calls
  const sbFetch = async (path, options = {}, urlOverride, keyOverride) => {
    const base = (urlOverride || supabaseUrl).replace(/\/$/, '');
    const key = keyOverride || supabaseKey;
    const res = await fetch(`${base}/rest/v1/${path}`, {
      ...options,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || `HTTP ${res.status}`);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  };

  // Fetch all goals for the logged-in user
  const fetchUserGoals = async (userPhone) => {
    if (!dbConfigured || !userPhone) return;
    setLoadingData(true);
    try {
      const memberRows = await sbFetch(
        `goal_members?user_phone=eq.${encodeURIComponent(userPhone)}&select=goal_id`
      );
      if (!memberRows || memberRows.length === 0) {
        setGoals([]);
        setSelectedGoalId(null);
        setMembers([]);
        setTransactions([]);
        setPlanEntries([]);
        setPlanProgress([]);
        return;
      }
      const ids = memberRows.map((m) => m.goal_id).join(',');
      const goalRows = await sbFetch(
        `savings_goals?id=in.(${ids})&order=created_at.desc`
      );
      setGoals(goalRows || []);
      if (goalRows && goalRows.length > 0) {
        setSelectedGoalId((prev) =>
          goalRows.some((g) => g.id === prev) ? prev : goalRows[0].id
        );
      }
    } catch (err) {
      showToast(`Failed to load goals: ${err.message}`, 'warning');
    } finally {
      setLoadingData(false);
    }
  };

  // Fetch members & transactions for the active goal
  const fetchGoalDetails = async (goalId) => {
    if (!dbConfigured || !goalId) {
      setMembers([]);
      setTransactions([]);
      setPlanEntries([]);
      setPlanProgress([]);
      return;
    }
    try {
      const [memberRows, txRows, entryRows, progressRows] = await Promise.all([
        sbFetch(`goal_members?goal_id=eq.${goalId}&order=joined_at.asc`),
        sbFetch(`goal_transactions?goal_id=eq.${goalId}&order=created_at.desc`),
        sbFetch(`goal_plan_entries?goal_id=eq.${goalId}&order=period_index.asc`),
        sbFetch(`goal_plan_progress?goal_id=eq.${goalId}&order=completed_at.desc`)
      ]);

      // Fetch full names for members
      let enrichedMembers = memberRows || [];
      if (enrichedMembers.length > 0) {
        const phones = enrichedMembers.map((m) => `"${m.user_phone}"`).join(',');
        const users = await sbFetch(`app_users?phone_number=in.(${phones})&select=phone_number,full_name`);
        enrichedMembers = enrichedMembers.map((m) => ({
          ...m,
          full_name: users?.find((u) => u.phone_number === m.user_phone)?.full_name || m.user_phone
        }));
      }

      setMembers(enrichedMembers);
      setTransactions(txRows || []);
      setPlanEntries(entryRows || []);
      setPlanProgress(progressRows || []);
    } catch (err) {
      showToast(`Error fetching goal details: ${err.message}`, 'warning');
    }
  };

  useEffect(() => {
    if (dbConfigured && currentUser?.phone_number) {
      void Promise.resolve().then(() => fetchUserGoals(currentUser.phone_number));
    }
  }, [dbConfigured, currentUser?.phone_number]);

  useEffect(() => {
    if (dbConfigured && selectedGoalId) {
      void Promise.resolve().then(() => fetchGoalDetails(selectedGoalId));
    }
  }, [dbConfigured, selectedGoalId]);

  const activeGoal = useMemo(
    () => goals.find((g) => g.id === selectedGoalId) || null,
    [goals, selectedGoalId]
  );

  const filteredPlanEntries = useMemo(() => {
    if (planFilter === 'all') return planEntries;
    return planEntries.filter((entry) => {
      const completedForUser = planProgress.some(
        (progress) =>
          progress.entry_id === entry.id &&
          progress.user_phone === currentUser?.phone_number
      );
      return planFilter === 'completed' ? completedForUser : !completedForUser;
    });
  }, [planEntries, planFilter, planProgress, currentUser?.phone_number]);

  // Live calculations strictly from Supabase transactions
  const stats = useMemo(() => {
    if (!activeGoal) {
      return {
        totalGoal: 0,
        perPersonGoal: 0,
        totalSaved: 0,
        totalWithdrawn: 0,
        totalRepaid: 0,
        netBalance: 0,
        outstandingLoan: 0,
        progressPercent: 0
      };
    }
    const perPersonGoal = Number(activeGoal.per_person_goal || 0);
    const memberCount = Math.max(members.length, 1);
    const totalGoal = perPersonGoal * memberCount;

    const totalSaved = transactions
      .filter((t) => t.type === 'saving')
      .reduce((s, t) => s + Number(t.amount), 0);
    const planSaved = planProgress.reduce((sum, progress) => {
      const entry = planEntries.find((item) => item.id === progress.entry_id);
      return sum + Number(entry?.amount || 0);
    }, 0);
    const combinedTotalSaved = totalSaved + planSaved;
    const totalWithdrawn = transactions
      .filter((t) => t.type === 'withdraw')
      .reduce((s, t) => s + Number(t.amount), 0);
    const totalRepaid = transactions
      .filter((t) => t.type === 'repay')
      .reduce((s, t) => s + Number(t.amount), 0);

    const outstandingLoan = Math.max(0, totalWithdrawn - totalRepaid);
    const netBalance = combinedTotalSaved - totalWithdrawn + totalRepaid;
    const progressPercent = totalGoal > 0 ? Math.min(100, (netBalance / totalGoal) * 100) : 0;

    return {
      totalGoal,
      perPersonGoal,
      totalSaved: combinedTotalSaved,
      totalWithdrawn,
      totalRepaid,
      netBalance,
      outstandingLoan,
      progressPercent
    };
  }, [activeGoal, members, transactions, planEntries, planProgress]);

  // Register or Login with phone number (stays logged in via localStorage)
  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError('');
    const phone = authPhone.trim().replace(/\s+/g, '');
    if (!phone || phone.length < 6) {
      setAuthError('Please enter a valid phone number.');
      return;
    }
    if (!authPin || authPin.length < 4) {
      setAuthError('PIN / Password must be at least 4 characters.');
      return;
    }

    setAuthLoading(true);
    try {
      if (authMode === 'register') {
        if (!authName.trim()) {
          setAuthError('Please enter your full name.');
          setAuthLoading(false);
          return;
        }
        const existing = await sbFetch(
          `app_users?phone_number=eq.${encodeURIComponent(phone)}`
        );
        if (existing && existing.length > 0) {
          setAuthError('This phone number is already registered. Please log in.');
          setAuthLoading(false);
          return;
        }
        const [created] = await sbFetch('app_users', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            phone_number: phone,
            full_name: authName.trim(),
            pin_hash: authPin
          })
        });
        const sessionUser = {
          phone_number: created.phone_number,
          full_name: created.full_name
        };
        localStorage.setItem(STORAGE_USER_KEY, JSON.stringify(sessionUser));
        setCurrentUser(sessionUser);
        showToast(`Welcome, ${sessionUser.full_name}!`, 'success');
      } else {
        const rows = await sbFetch(
          `app_users?phone_number=eq.${encodeURIComponent(phone)}`
        );
        if (!rows || rows.length === 0) {
          setAuthError('No account found with this phone number.');
          setAuthLoading(false);
          return;
        }
        if (rows[0].pin_hash !== authPin) {
          setAuthError('Incorrect PIN / Password.');
          setAuthLoading(false);
          return;
        }
        const sessionUser = {
          phone_number: rows[0].phone_number,
          full_name: rows[0].full_name
        };
        localStorage.setItem(STORAGE_USER_KEY, JSON.stringify(sessionUser));
        setCurrentUser(sessionUser);
        showToast(`Welcome back, ${sessionUser.full_name}!`, 'success');
      }
    } catch (err) {
      setAuthError(err.message || 'Authentication failed.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogout = () => {
    localStorage.removeItem(STORAGE_USER_KEY);
    setCurrentUser(null);
    setGoals([]);
    setSelectedGoalId(null);
    setMembers([]);
    setTransactions([]);
    setPlanEntries([]);
    setPlanProgress([]);
  };

  // Create a new Self or Grouped Goal in Supabase
  const handleCreateGoal = async (e) => {
    e.preventDefault();
    const amount = Number(newGoalAmount);
    if (!newGoalTitle.trim() || !amount || amount <= 0) {
      showToast('Enter a valid goal title and amount.', 'warning');
      return;
    }
    if (!newGoalStartDate || !newGoalEndDate) {
      showToast('Choose a start date and end date.', 'warning');
      return;
    }
    if (new Date(`${newGoalEndDate}T00:00:00`) < new Date(`${newGoalStartDate}T00:00:00`)) {
      showToast('End date must be on or after the start date.', 'warning');
      return;
    }
    const periods = buildPlanPeriods(newGoalFrequency, newGoalStartDate, newGoalEndDate);
    if (periods.length === 0) {
      showToast('Choose a valid date range.', 'warning');
      return;
    }
    if (periods.length > 1000) {
      showToast('This date range is too long. Use no more than 1000 periods.', 'warning');
      return;
    }
    try {
      const ownerRows = await sbFetch(
        `app_users?phone_number=eq.${encodeURIComponent(currentUser.phone_number)}&select=phone_number`
      );
      if (!ownerRows || ownerRows.length === 0) {
        localStorage.removeItem(STORAGE_USER_KEY);
        setCurrentUser(null);
        showToast('Your saved session is no longer registered. Please register or log in again.', 'warning');
        return;
      }

      const [created] = await sbFetch('savings_goals', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          title: newGoalTitle.trim(),
          plan_type: newGoalType,
          frequency: newGoalFrequency,
          per_person_goal: amount,
          start_date: newGoalStartDate,
          end_date: newGoalEndDate,
          created_by_phone: currentUser.phone_number
        })
      });

      await sbFetch('goal_members', {
        method: 'POST',
        body: JSON.stringify({
          goal_id: created.id,
          user_phone: currentUser.phone_number,
          role: 'owner'
        })
      });

      const planAmounts = distributePlanAmounts(amount, periods.length);
      await sbFetch('goal_plan_entries', {
        method: 'POST',
        body: JSON.stringify(periods.map((period, index) => ({
          goal_id: created.id,
          period_index: period.index,
          period_start: period.start,
          period_end: period.end,
          amount: planAmounts[index]
        })))
      });

      setShowCreateGoal(false);
      setNewGoalTitle('');
      setNewGoalAmount('');
      await fetchUserGoals(currentUser.phone_number);
      setSelectedGoalId(created.id);
      showToast(`Created "${created.title}"!`, 'success');
    } catch (err) {
      showToast(`Failed to create goal: ${err.message}`, 'warning');
    }
  };

  // Exact Phone Number Search & Add Member to Grouped Goal
  const handleAddMemberByPhone = async (e) => {
    e.preventDefault();
    setAddMemberError('');
    const exactPhone = searchPhone.trim().replace(/\s+/g, '');
    if (!exactPhone) {
      setAddMemberError('Please enter an exact phone number.');
      return;
    }
    if (!activeGoal || activeGoal.plan_type !== 'grouped') {
      setAddMemberError('Switch to a Grouped goal to add members.');
      return;
    }

    setAddingMember(true);
    try {
      const foundUsers = await sbFetch(
        `app_users?phone_number=eq.${encodeURIComponent(exactPhone)}`
      );
      if (!foundUsers || foundUsers.length === 0) {
        setAddMemberError(`No registered user found with phone number "${exactPhone}".`);
        setAddingMember(false);
        return;
      }

      const targetUser = foundUsers[0];
      if (members.some((m) => m.user_phone === targetUser.phone_number)) {
        setAddMemberError(`${targetUser.phone_number} is already in this group.`);
        setAddingMember(false);
        return;
      }

      await sbFetch('goal_members', {
        method: 'POST',
        body: JSON.stringify({
          goal_id: activeGoal.id,
          user_phone: targetUser.phone_number,
          role: 'member'
        })
      });

      setSearchPhone('');
      await fetchGoalDetails(activeGoal.id);
      showToast(`Added ${targetUser.phone_number} to the group!`, 'success');
    } catch (err) {
      setAddMemberError(err.message || 'Could not add member.');
    } finally {
      setAddingMember(false);
    }
  };

  const togglePlanEntry = async (entry) => {
    if (!activeGoal) return;
    const existing = planProgress.find(
      (progress) => progress.entry_id === entry.id && progress.user_phone === currentUser.phone_number
    );
    try {
      if (existing) {
        await sbFetch(`goal_plan_progress?id=eq.${existing.id}`, { method: 'DELETE' });
        setPlanProgress((previous) => previous.filter((progress) => progress.id !== existing.id));
      } else {
        const [createdProgress] = await sbFetch('goal_plan_progress', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            goal_id: activeGoal.id,
            entry_id: entry.id,
            user_phone: currentUser.phone_number
          })
        });
        setPlanProgress((previous) => [createdProgress, ...previous]);
      }
    } catch (err) {
      showToast(`Could not update plan progress: ${err.message}`, 'warning');
    }
  };

  // Record Saving / Emergency Withdraw / Repay in Supabase
  const handleTxSubmit = async (e) => {
    e.preventDefault();
    setTxError('');
    const amt = Number(txAmount);
    if (!amt || amt <= 0) {
      setTxError('Please enter a valid positive amount.');
      return;
    }
    if (txModalType === 'withdraw' && amt > stats.netBalance) {
      setTxError(`Insufficient balance. Available: ${formatINR(stats.netBalance)}`);
      return;
    }
    if (txModalType === 'repay' && amt > stats.outstandingLoan) {
      setTxError(`Exceeds amount owed (${formatINR(stats.outstandingLoan)}).`);
      return;
    }

    setSubmittingTx(true);
    try {
      await sbFetch('goal_transactions', {
        method: 'POST',
        body: JSON.stringify({
          goal_id: activeGoal.id,
          user_phone: currentUser.phone_number,
          user_name: currentUser.full_name,
          type: txModalType,
          amount: amt,
          note:
            txNote.trim() ||
            (txModalType === 'saving'
              ? `${activeGoal.frequency} saving`
              : txModalType === 'withdraw'
              ? 'Emergency withdrawal'
              : 'Emergency repayment')
        })
      });

      setTxModalType(null);
      setTxAmount('');
      setTxNote('');
      await fetchGoalDetails(activeGoal.id);
      showToast(
        txModalType === 'saving'
          ? `Saved ${formatINR(amt)}!`
          : txModalType === 'withdraw'
          ? `Withdrew ${formatINR(amt)}`
          : `Repaid ${formatINR(amt)}!`,
        txModalType === 'withdraw' ? 'warning' : 'success'
      );
    } catch (err) {
      setTxError(err.message || 'Transaction failed.');
    } finally {
      setSubmittingTx(false);
    }
  };

  // ========================================================================
  // SCREEN 1: Supabase Connection Setup (Shown once before first use)
  // ========================================================================
  if (!dbConfigured) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-lg w-full bg-white rounded-3xl border border-slate-200 shadow-xl p-6 sm:p-8 space-y-5">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-rose-500 to-pink-600 flex items-center justify-center text-white">
              <Database className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-slate-900">Supabase Configuration Missing</h1>
              <p className="text-xs text-slate-500">
                Configuration must be provided only through the local `.env` file.
              </p>
            </div>
          </div>
          <pre className="text-xs rounded-xl bg-slate-900 text-emerald-300 p-4 whitespace-pre-wrap">{`VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key`}</pre>
          <p className="text-xs text-slate-500">Save these values in `.env`, then restart the Vite server.</p>
        </div>
      </div>
    );
  }

  // ========================================================================
  // SCREEN 2: Register / Login with Phone Number
  // ========================================================================
  if (!currentUser) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200 shadow-xl p-6 sm:p-8 space-y-6">
          <div className="text-center space-y-2">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-rose-500 to-pink-600 flex items-center justify-center text-white mx-auto">
              <Heart className="w-6 h-6 fill-current" />
            </div>
            <h1 className="text-2xl font-extrabold text-slate-900">TogetherSave</h1>
            <p className="text-xs text-slate-500">
              {authMode === 'login'
                ? 'Sign in with your phone number to access your savings goals.'
                : 'Create a free account using your unique phone number.'}
            </p>
          </div>

          <div className="flex bg-slate-100 p-1 rounded-xl">
            <button
              onClick={() => {
                setAuthMode('login');
                setAuthError('');
              }}
              className={`flex-1 py-2 rounded-lg text-xs font-bold transition-all ${
                authMode === 'login' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'
              }`}
            >
              Login
            </button>
            <button
              onClick={() => {
                setAuthMode('register');
                setAuthError('');
              }}
              className={`flex-1 py-2 rounded-lg text-xs font-bold transition-all ${
                authMode === 'register' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'
              }`}
            >
              Register
            </button>
          </div>

          <form onSubmit={handleAuthSubmit} className="space-y-4">
            {authMode === 'register' && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Full Name
                </label>
                <input
                  type="text"
                  required
                  value={authName}
                  onChange={(e) => setAuthName(e.target.value)}
                  placeholder="Enter your name"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-rose-500/20"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Phone Number (Unique ID)
              </label>
              <div className="relative">
                <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="tel"
                  required
                  value={authPhone}
                  onChange={(e) => setAuthPhone(e.target.value)}
                  placeholder="e.g. 9876543210"
                  className="w-full pl-9 pr-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-rose-500/20"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                PIN / Password
              </label>
              <input
                type="password"
                required
                value={authPin}
                onChange={(e) => setAuthPin(e.target.value)}
                placeholder="At least 4 characters"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-rose-500/20"
              />
            </div>

            {authError && (
              <div className="p-3 rounded-xl bg-red-50 text-red-700 text-xs font-medium flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{authError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={authLoading}
              className="w-full py-3 rounded-xl bg-rose-600 text-white font-bold text-sm hover:bg-rose-700 disabled:opacity-60 flex items-center justify-center gap-2"
            >
              {authLoading && <Loader2 className="w-4 h-4 animate-spin" />}
              {authMode === 'login' ? 'Sign In & Stay Logged In' : 'Create Account'}
            </button>
          </form>

        </div>
      </div>
    );
  }

  // ========================================================================
  // SCREEN 3: Main Authenticated Dashboard (100% Live Supabase Data)
  // ========================================================================
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-20">
      {/* Header */}
      <header className="sticky top-0 z-30 bg-white/80 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-rose-500 to-pink-600 flex items-center justify-center text-white">
              <Heart className="w-5 h-5 fill-current" />
            </div>
            <div>
              <h1 className="text-base font-bold leading-tight">TogetherSave</h1>
              <p className="text-[11px] text-slate-500 flex items-center gap-1">
                <ShieldCheck className="w-3 h-3 text-emerald-500" />
                {currentUser.full_name} ({currentUser.phone_number})
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowCreateGoal(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 text-white hover:bg-rose-700 text-xs font-bold"
            >
              <Plus className="w-4 h-4" />
              <span className="hidden sm:inline">New Goal</span>
            </button>
            <button
              onClick={handleLogout}
              title="Logout"
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-100"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 pt-6 space-y-6">
        {/* Goal Selector Bar */}
        {loadingData ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500 flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading your goals from Supabase...
          </div>
        ) : goals.length === 0 ? (
          <div className="bg-white rounded-3xl border border-slate-200 p-10 text-center space-y-4">
            <Target className="w-12 h-12 text-rose-500 mx-auto" />
            <h2 className="text-lg font-bold text-slate-900">No savings goals yet</h2>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              Create your first <strong>Self</strong> or <strong>Grouped</strong> savings plan with daily, weekly, or monthly frequency.
            </p>
            <button
              onClick={() => setShowCreateGoal(true)}
              className="px-5 py-2.5 rounded-xl bg-rose-600 text-white text-sm font-bold hover:bg-rose-700"
            >
              + Create Your First Goal
            </button>
          </div>
        ) : (
          <>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {goals.map((g) => (
                <button
                  key={g.id}
                  onClick={() => {
                    setSelectedGoalId(g.id);
                    setPlanFilter('all');
                  }}
                  className={`px-4 py-2 rounded-xl text-xs font-bold border shrink-0 transition-all flex items-center gap-2 ${
                    g.id === selectedGoalId
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:border-rose-300'
                  }`}
                >
                  {g.plan_type === 'grouped' ? <Users className="w-3.5 h-3.5" /> : <Target className="w-3.5 h-3.5" />}
                  <span>{g.title}</span>
                  <span className="uppercase text-[10px] opacity-75">({g.frequency})</span>
                </button>
              ))}
            </div>

            {activeGoal && (
              <>
                {/* Hero Goal Progress Card */}
                <section className="rounded-3xl bg-gradient-to-br from-slate-900 via-slate-800 to-rose-950 text-white p-6 sm:p-8 shadow-xl">
                  <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
                    <div className="space-y-2">
                      <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-white/10 text-rose-200 text-xs font-semibold uppercase">
                        <Calendar className="w-3.5 h-3.5" />
                        {activeGoal.plan_type} • {activeGoal.frequency}
                      </div>
                      <div className="text-4xl font-extrabold">{formatINR(stats.netBalance)}</div>
                      <p className="text-sm text-slate-300">
                        Total Goal ({members.length} × {formatINR(stats.perPersonGoal)}):{' '}
                        <span className="font-bold text-white">{formatINR(stats.totalGoal)}</span>
                      </p>
                    </div>
                    <div className="w-full md:w-72 space-y-2">
                      <div className="flex justify-between text-xs font-semibold">
                        <span>Progress</span>
                        <span className="text-rose-300">{stats.progressPercent.toFixed(1)}%</span>
                      </div>
                      <div className="w-full h-3 bg-white/10 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-rose-500 to-amber-400 rounded-full transition-all"
                          style={{ width: `${stats.progressPercent}%` }}
                        />
                      </div>
                      <div className="flex flex-wrap gap-2 pt-2">
                        <button
                          onClick={() => {
                            setTxModalType('withdraw');
                            setTxError('');
                          }}
                          className="py-2 px-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold flex items-center gap-1"
                        >
                          <ArrowUpRight className="w-3.5 h-3.5" /> Withdraw
                        </button>
                        {stats.outstandingLoan > 0 && (
                          <button
                            onClick={() => {
                              setTxModalType('repay');
                              setTxAmount(String(stats.outstandingLoan));
                              setTxError('');
                            }}
                            className="py-2 px-3 rounded-xl bg-blue-500 hover:bg-blue-600 text-white text-xs font-bold flex items-center gap-1"
                          >
                            <ArrowDownLeft className="w-3.5 h-3.5" /> Repay
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </section>

                {/* Navigation Tabs */}
                <div className="flex items-center gap-2 border-b border-slate-200 overflow-x-auto">
                  {[
                    { id: 'overview', label: 'Transactions', icon: History },
                    { id: 'plan', label: 'Savings Plan', icon: Calendar },
                    { id: 'members', label: `Members (${members.length})`, icon: Users }
                  ].map((tab) => {
                    const Icon = tab.icon;
                    return (
                      <button
                        key={tab.id}
                        onClick={() => setActiveTab(tab.id)}
                        className={`px-4 py-2.5 text-xs font-bold border-b-2 flex items-center gap-1.5 shrink-0 ${
                          activeTab === tab.id
                            ? 'border-rose-600 text-rose-600'
                            : 'border-transparent text-slate-500'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                {/* Tab: Transactions */}
                {activeTab === 'overview' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-3 gap-3">
                      <div className="bg-white p-4 rounded-2xl border border-slate-200">
                        <div className="text-[11px] text-slate-500 font-medium">Total Saved</div>
                        <div className="text-lg font-extrabold text-emerald-600">{formatINR(stats.totalSaved)}</div>
                      </div>
                      <div className="bg-white p-4 rounded-2xl border border-slate-200">
                        <div className="text-[11px] text-slate-500 font-medium">Withdrawn</div>
                        <div className="text-lg font-extrabold text-amber-600">{formatINR(stats.totalWithdrawn)}</div>
                      </div>
                      <div className="bg-white p-4 rounded-2xl border border-slate-200">
                        <div className="text-[11px] text-slate-500 font-medium">To Repay</div>
                        <div className="text-lg font-extrabold text-rose-600">{formatINR(stats.outstandingLoan)}</div>
                      </div>
                    </div>

                    {transactions.length === 0 ? (
                      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-500">
                        No transactions recorded in Supabase yet.
                      </div>
                    ) : (
                      <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
                        {transactions.map((tx) => (
                          <div key={tx.id} className="p-4 flex items-center justify-between gap-3">
                            <div>
                              <div className="text-sm font-bold text-slate-900">{tx.note}</div>
                              <div className="text-xs text-slate-400">
                                {tx.user_name} ({tx.user_phone}) •{' '}
                                {new Date(tx.created_at).toLocaleDateString('en-IN', {
                                  day: 'numeric',
                                  month: 'short',
                                  year: 'numeric'
                                })}
                              </div>
                            </div>
                            <div
                              className={`text-base font-extrabold ${
                                tx.type === 'withdraw' ? 'text-amber-600' : 'text-emerald-600'
                              }`}
                            >
                              {tx.type === 'withdraw' ? '-' : '+'}
                              {formatINR(tx.amount)}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Tab: Daily / Weekly / Monthly Savings Plan */}
                {activeTab === 'plan' && (
                  <div className="space-y-4">
                    <div className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <div>
                        <div className="text-sm font-bold text-slate-900 capitalize">
                          {activeGoal.frequency} savings plan
                        </div>
                        <div className="text-xs text-slate-500">
                          {activeGoal.start_date} to {activeGoal.end_date} • {planEntries.length} periods
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-lg font-extrabold text-emerald-600">
                          {planProgress.filter((progress) => progress.user_phone === currentUser.phone_number).length}
                          /{planEntries.length}
                        </div>
                        <div className="text-[11px] text-slate-400">your completed periods</div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 overflow-x-auto">
                      {[
                        { id: 'all', label: 'All' },
                        { id: 'completed', label: 'Completed' },
                        { id: 'not_completed', label: 'Not Completed' }
                      ].map((filter) => (
                        <button
                          key={filter.id}
                          type="button"
                          onClick={() => setPlanFilter(filter.id)}
                          className={`px-3 py-2 rounded-xl text-xs font-bold border whitespace-nowrap transition-colors ${
                            planFilter === filter.id
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-white text-slate-600 border-slate-200 hover:border-rose-300'
                          }`}
                        >
                          {filter.label}
                        </button>
                      ))}
                      <span className="ml-auto text-xs font-semibold text-slate-400 whitespace-nowrap">
                        {filteredPlanEntries.length} of {planEntries.length}
                      </span>
                    </div>

                    {planEntries.length === 0 ? (
                      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-500">
                        No plan periods are configured for this goal.
                      </div>
                    ) : filteredPlanEntries.length === 0 ? (
                      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-500">
                        No {planFilter === 'completed' ? 'completed' : 'not completed'} periods found.
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
                        {filteredPlanEntries.map((entry) => {
                          const completedForUser = planProgress.some(
                            (progress) =>
                              progress.entry_id === entry.id &&
                              progress.user_phone === currentUser.phone_number
                          );
                          const completedCount = planProgress.filter(
                            (progress) => progress.entry_id === entry.id
                          ).length;
                          return (
                            <button
                              key={entry.id}
                              type="button"
                              onClick={() => togglePlanEntry(entry)}
                              className={`min-h-28 rounded-2xl border p-3 text-left transition-all ${
                                completedForUser
                                  ? 'bg-emerald-50 border-emerald-300 shadow-sm'
                                  : 'bg-white border-slate-200 hover:border-rose-300'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="text-[11px] font-bold uppercase text-slate-400">
                                  {activeGoal.frequency === 'daily'
                                    ? `Day ${entry.period_index}`
                                    : activeGoal.frequency === 'weekly'
                                    ? `Week ${entry.period_index}`
                                    : `Month ${entry.period_index}`}
                                </div>
                                <span
                                  className={`w-5 h-5 rounded-full border flex items-center justify-center text-xs ${
                                    completedForUser
                                      ? 'bg-emerald-500 border-emerald-500 text-white'
                                      : 'border-slate-300 text-transparent'
                                  }`}
                                >
                                  ✓
                                </span>
                              </div>
                              <div className="mt-3 text-lg font-extrabold text-slate-900">
                                {formatINR(entry.amount)}
                              </div>
                              <div className="mt-1 text-[10px] leading-tight text-slate-500">
                                {entry.period_start}
                                {entry.period_start !== entry.period_end ? ` – ${entry.period_end}` : ''}
                              </div>
                              {members.length > 1 && (
                                <div className="mt-2 text-[10px] font-semibold text-slate-400">
                                  {completedCount}/{members.length} completed
                                </div>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Tab: Members & Exact Phone Number Search */}
                {activeTab === 'members' && (
                  <div className="space-y-4 max-w-2xl">
                    {activeGoal.plan_type === 'grouped' && (
                      <form
                        onSubmit={handleAddMemberByPhone}
                        className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3"
                      >
                        <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                          <UserPlus className="w-4 h-4 text-rose-500" />
                          Add Registered User by Exact Phone Number
                        </h3>
                        <div className="flex gap-2">
                          <div className="relative flex-1">
                            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="tel"
                              value={searchPhone}
                              onChange={(e) => {
                                setSearchPhone(e.target.value);
                                setAddMemberError('');
                              }}
                              placeholder="Enter exact registered phone number"
                              className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 text-sm"
                            />
                          </div>
                          <button
                            type="submit"
                            disabled={addingMember}
                            className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 disabled:opacity-60"
                          >
                            {addingMember ? 'Searching...' : 'Add User'}
                          </button>
                        </div>
                        {addMemberError && (
                          <div className="p-2.5 rounded-xl bg-red-50 text-red-700 text-xs font-medium flex items-center gap-2">
                            <AlertCircle className="w-4 h-4 shrink-0" />
                            {addMemberError}
                          </div>
                        )}
                      </form>
                    )}

                    <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-100">
                      {members.map((m) => {
                        const saved = transactions
                          .filter((t) => t.user_phone === m.user_phone && t.type === 'saving')
                          .reduce((s, t) => s + Number(t.amount), 0);
                        const planSaved = planProgress
                          .filter((progress) => progress.user_phone === m.user_phone)
                          .reduce((sum, progress) => {
                            const entry = planEntries.find((item) => item.id === progress.entry_id);
                            return sum + Number(entry?.amount || 0);
                          }, 0);
                        return (
                          <div key={m.id} className="p-4 flex items-center justify-between">
                            <div>
                              <div className="text-sm font-bold text-slate-900">{m.full_name}</div>
                              <div className="text-xs text-slate-400">
                                {m.user_phone} • <span className="uppercase">{m.role}</span>
                              </div>
                            </div>
                            <div className="text-right">
                              <div className="text-sm font-extrabold text-emerald-600">{formatINR(saved + planSaved)}</div>
                              <div className="text-[11px] text-slate-400">
                                Target: {formatINR(stats.perPersonGoal)}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

              </>
            )}
          </>
        )}
      </main>

      {/* Create Goal Modal */}
      {showCreateGoal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold">Create Savings Goal</h2>
              <button onClick={() => setShowCreateGoal(false)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateGoal} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Goal Title</label>
                <input
                  type="text"
                  required
                  value={newGoalTitle}
                  onChange={(e) => setNewGoalTitle(e.target.value)}
                  placeholder="e.g. Vacation Fund"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Plan Type</label>
                  <select
                    value={newGoalType}
                    onChange={(e) => setNewGoalType(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold"
                  >
                    <option value="self">Self Plan</option>
                    <option value="grouped">Grouped Plan</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Frequency</label>
                  <select
                    value={newGoalFrequency}
                    onChange={(e) => setNewGoalFrequency(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold"
                  >
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                    <option value="monthly">Monthly</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Target Amount Per Person (₹)
                </label>
                <input
                  type="number"
                  min="10"
                  step="10"
                  required
                  value={newGoalAmount}
                  onChange={(e) => setNewGoalAmount(e.target.value)}
                  placeholder="e.g. 50000"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-base font-bold"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Start Date</label>
                  <input
                    type="date"
                    required
                    value={newGoalStartDate}
                    onChange={(e) => setNewGoalStartDate(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">End Date</label>
                  <input
                    type="date"
                    required
                    min={newGoalStartDate}
                    value={newGoalEndDate}
                    onChange={(e) => setNewGoalEndDate(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
              </div>
              <button
                type="submit"
                className="w-full py-3 rounded-xl bg-rose-600 text-white font-bold text-sm hover:bg-rose-700"
              >
                Create Goal
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Transaction Modal */}
      {txModalType && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold capitalize">
                {txModalType === 'saving'
                  ? 'Add Saving'
                  : txModalType === 'withdraw'
                  ? 'Emergency Withdrawal'
                  : 'Repay Withdrawal'}
              </h2>
              <button onClick={() => setTxModalType(null)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleTxSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Amount (₹)</label>
                <input
                  type="number"
                  min="1"
                  required
                  value={txAmount}
                  onChange={(e) => setTxAmount(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-base font-bold"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Note</label>
                <input
                  type="text"
                  value={txNote}
                  onChange={(e) => setTxNote(e.target.value)}
                  placeholder="Optional note"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
                />
              </div>
              {txError && (
                <div className="p-2.5 rounded-xl bg-red-50 text-red-700 text-xs font-medium">
                  {txError}
                </div>
              )}
              <button
                type="submit"
                disabled={submittingTx}
                className="w-full py-3 rounded-xl bg-slate-900 text-white font-bold text-sm hover:bg-slate-800"
              >
                {submittingTx ? 'Saving...' : 'Confirm'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-full bg-slate-900 text-white text-xs font-semibold shadow-xl">
          {toast.message}
        </div>
      )}
    </div>
  );
}