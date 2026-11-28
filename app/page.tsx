'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';
import './styles.css';

type Field = { id: string; page: string; tab: string; x: number; y: number; w: number; h: number; fs: number; value: string; label: string; initial: boolean };
type Page = { id: string; tab: string; number: number; w: number; h: number; image: string };
type Tab = { id: string; label: string; subtitle: string; color: string };
type Manifest = { pages: Page[]; fields: Field[]; tabs: Tab[]; baseState: Record<string, { value: string; fs: number }> };
type Edit = { value: string; fs: number; updatedBy?: string; updatedAt?: string };
type Person = { userId: string; name: string; tab?: string; fieldId?: string; changedAt?: number };
type Actor = { userId: string; name: string };

const PEOPLE = ['Doanh', 'Lâm', 'Khanh', 'Liên', 'Lan', 'Hương'];
const COLORS: Record<string, string> = { Doanh: '#4169e1', 'Lâm': '#b55c25', Khanh: '#13856d', 'Liên': '#a14e9a', Lan: '#c17b11', 'Hương': '#58677c' };
const TAB_ICONS: Record<string, string> = { b2: '◎', b3: '♧', b4: '◈', b5: '↗', b6: '◇', canvas: '▦' };

export default function Home() {
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [manifestError, setManifestError] = useState('');
  const [actor, setActor] = useState<Actor | null>(null);
  const [activeTab, setActiveTab] = useState('b2');
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [activePeople, setActivePeople] = useState<Person[]>([]);
  const [activity, setActivity] = useState<{ name: string; label: string; when: string }[]>([]);
  const [selected, setSelected] = useState<Field | null>(null);
  const [draft, setDraft] = useState('');
  const [fontSize, setFontSize] = useState(10);
  const [connection, setConnection] = useState<'loading' | 'cloud' | 'demo' | 'error'>('loading');
  const [liveConnected, setLiveConnected] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState('');
  const [search, setSearch] = useState('');
  const [zoom, setZoom] = useState(1.35);
  const actorRef = useRef<Actor | null>(null);
  const tabRef = useRef(activeTab);
  const fieldRef = useRef<string | undefined>(undefined);
  const supabaseRef = useRef<SupabaseClient | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const manifestRef = useRef<Manifest | null>(null);
  const editsRef = useRef(edits);
  const presenceRequestRef = useRef(0);
  const presenceReadyRef = useRef(false);
  const presenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const presenceTimesRef = useRef<number[]>([]);
  const lastPresenceRef = useRef('');
  const desiredPresenceRef = useRef<{ tab: string; fieldId?: string }>({ tab: 'b2' });

  useEffect(() => { actorRef.current = actor; }, [actor]);
  useEffect(() => { tabRef.current = activeTab; }, [activeTab]);
  useEffect(() => { manifestRef.current = manifest; }, [manifest]);
  useEffect(() => { editsRef.current = edits; }, [edits]);

  const notify = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(''), 2600);
  }, []);

  useEffect(() => {
    fetch('/change-plan/manifest.json').then(async (r) => {
      if (!r.ok) throw new Error('Không tải được dữ liệu mẫu.');
      setManifest(await r.json());
    }).catch((e) => setManifestError(e.message || 'Không tải được dữ liệu mẫu.'));
    try {
      const stored = sessionStorage.getItem('change-plan-actor');
      if (stored) setActor({ ...JSON.parse(stored), userId: crypto.randomUUID() });
      const local = localStorage.getItem('change-plan-edits');
      if (local) setEdits(JSON.parse(local));
    } catch { /* Browser storage may be disabled; cloud mode remains available. */ }
  }, []);

  const getFieldLabel = useCallback((id?: string) => {
    const field = manifestRef.current?.fields.find((f) => f.id === id);
    if (!field) return 'đang trong tài liệu';
    const label = manifestRef.current?.baseState[field.id]?.value.replace(/\s+/g, ' ') ?? field.label;
    return `${field.tab.toUpperCase()} · trang ${field.page.split('-').pop()} · ${label.slice(0, 50)}${label.length > 50 ? '…' : ''}`;
  }, []);

  const applyRemoteEdit = useCallback((raw: Record<string, unknown>) => {
    const id = String(raw.field_id ?? raw.fieldId ?? '');
    if (!id) return;
    const value = String(raw.value ?? '');
    const fs = Number(raw.font_size ?? raw.fs ?? 10);
    const by = String(raw.updated_by ?? raw.name ?? 'Thành viên');
    const at = String(raw.updated_at ?? new Date().toISOString());
    setEdits((current) => {
      const next = { ...current, [id]: { value, fs, updatedBy: by, updatedAt: at } };
      editsRef.current = next;
      try { localStorage.setItem('change-plan-edits', JSON.stringify(next)); } catch { /* ignored */ }
      return next;
    });
    const field = manifestRef.current?.fields.find((f) => f.id === id);
    const label = field ? `${field.tab.toUpperCase()} · ${(manifestRef.current?.baseState[id]?.value.replace(/\s+/g, ' ') ?? field.label).slice(0, 42)}` : id;
    setActivity((prev) => [{ name: by, label, when: at }, ...prev].slice(0, 8));
  }, []);

  // Presence is stateful: Supabase maintains the session without repeated track calls.
  // Reserve one of the five allowed calls per 30 seconds for an explicit untrack.
  const schedulePresence = useCallback(() => {
    if (presenceTimerRef.current) clearTimeout(presenceTimerRef.current);
    const publish = () => {
      presenceTimerRef.current = null;
      const channel = channelRef.current;
      const currentActor = actorRef.current;
      if (!presenceReadyRef.current || !channel || !currentActor) return;
      const state = desiredPresenceRef.current;
      const signature = JSON.stringify([currentActor.userId, state.tab, state.fieldId ?? null]);
      if (signature === lastPresenceRef.current) return;
      const now = Date.now();
      presenceTimesRef.current = presenceTimesRef.current.filter((time) => now - time < 30_000);
      if (presenceTimesRef.current.length >= 4) {
        presenceTimerRef.current = setTimeout(publish, Math.max(1, 30_050 - (now - presenceTimesRef.current[0])));
        return;
      }
      presenceTimesRef.current.push(now);
      lastPresenceRef.current = signature;
      void channel.track({ name: currentActor.name, tab: state.tab, fieldId: state.fieldId, pageId: state.fieldId?.split('-').slice(0, 2).join('-') }).then((result) => {
        if (result !== 'ok' && lastPresenceRef.current === signature) lastPresenceRef.current = '';
      }).catch(() => { if (lastPresenceRef.current === signature) lastPresenceRef.current = ''; });
    };
    presenceTimerRef.current = setTimeout(publish, 150);
  }, []);

  const sendPresence = useCallback(async (action: 'enter' | 'heartbeat' | 'leave', fieldId?: string) => {
    const currentActor = actorRef.current;
    const channel = channelRef.current;
    if (!currentActor) return;
    try {
      if (channel) {
        if (action === 'leave') {
          if (presenceTimerRef.current) clearTimeout(presenceTimerRef.current);
          presenceTimerRef.current = null;
          presenceReadyRef.current = false;
          await channel.untrack();
        } else {
          desiredPresenceRef.current = { tab: tabRef.current, fieldId };
          if (presenceReadyRef.current) schedulePresence();
        }
      } else if (process.env.NODE_ENV === 'development' && !process.env.NEXT_PUBLIC_SUPABASE_URL && !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
        const requestId = ++presenceRequestRef.current;
        const response = await fetch('/api/presence', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...currentActor, tab: tabRef.current, fieldId, action: action === 'leave' ? 'leave' : 'heartbeat' }) });
        if (!response.ok) throw new Error('Presence unavailable');
        const payload = await response.json();
        if (action !== 'leave' && requestId === presenceRequestRef.current && actorRef.current?.userId === currentActor.userId) setActivePeople((payload.members as Person[]).filter((p) => p.userId !== currentActor.userId));
      }
    } catch { /* transient connection; presence will recover on next heartbeat */ }
  }, [schedulePresence]);

  useEffect(() => {
    if (!actor || !manifest) return;
    let cancelled = false;
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    let channel: RealtimeChannel | null = null;
    let client: SupabaseClient | null = null;

    const loadInitial = async () => {
      try {
        const response = await fetch('/api/changes', { cache: 'no-store' });
        if (!response.ok) throw new Error('API unavailable');
        const payload = await response.json();
        const rows = Array.isArray(payload) ? payload : payload.edits ?? payload.changes ?? [];
        if (!cancelled && rows.length) rows.forEach((row: Record<string, unknown>) => applyRemoteEdit(row));
        if (!cancelled) setConnection(payload.configured === false ? 'demo' : 'cloud');
      } catch {
        if (!cancelled) setConnection(supabaseUrl || anonKey ? 'error' : 'demo');
      }
    };

    void loadInitial();
    if (supabaseUrl && anonKey) {
      try {
        client = createClient(supabaseUrl, anonKey);
        supabaseRef.current = client;
        channel = client.channel('change-plan', { config: { presence: { key: actor.userId } } });
        channel.on('presence', { event: 'sync' }, () => {
          const state = channel?.presenceState() ?? {};
          const peers = Object.entries(state).flatMap(([key, entries]) => (entries as unknown[]).map((entry) => ({ ...(entry as Person), userId: (entry as Person).userId ?? key }))).filter((p) => p.userId !== actor.userId);
          if (!cancelled) setActivePeople(peers);
        });
        channel.on('postgres_changes', { event: '*', schema: 'public', table: 'field_edits' }, (payload) => {
          if (payload.new && 'field_id' in payload.new) applyRemoteEdit(payload.new as Record<string, unknown>);
        });
        channelRef.current = channel;
        channel.subscribe((status) => {
          if (status === 'SUBSCRIBED' && !cancelled) {
            setLiveConnected(true);
            presenceReadyRef.current = true;
            lastPresenceRef.current = '';
            void sendPresence('heartbeat', fieldRef.current);
          } else if (!cancelled && (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED')) {
            presenceReadyRef.current = false;
            setLiveConnected(false);
            setActivePeople([]);
          }
        });
      } catch { /* The app works in local demo mode when cloud is not configured. */ }
    }

    const poll = window.setInterval(() => {
      void fetch('/api/changes', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null).then((payload) => {
        const rows = Array.isArray(payload) ? payload : payload?.edits ?? payload?.changes ?? [];
        rows.forEach((row: Record<string, unknown>) => {
          const id = String(row.field_id ?? row.fieldId ?? '');
          const incomingTime = String(row.updated_at ?? '');
          const currentTime = editsRef.current[id]?.updatedAt ?? '';
          if (id && incomingTime > currentTime) applyRemoteEdit(row);
        });
      }).catch(() => undefined);
    }, 7000);
    void sendPresence('heartbeat', fieldRef.current);
    const heartbeat = channel ? null : window.setInterval(() => { void sendPresence('heartbeat', fieldRef.current); }, 1000);
    const onVisible = () => { if (document.visibilityState === 'visible') void sendPresence('heartbeat', fieldRef.current); };
    const onUnload = () => { void sendPresence('leave'); };
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(poll);
      if (heartbeat !== null) window.clearInterval(heartbeat);
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      setLiveConnected(false);
      presenceReadyRef.current = false;
      if (presenceTimerRef.current) clearTimeout(presenceTimerRef.current);
      presenceTimerRef.current = null;
      lastPresenceRef.current = '';
      if (!channel) void sendPresence('leave');
      if (channel && client) void client.removeChannel(channel);
      if (channelRef.current === channel) channelRef.current = null;
    };
    // Presence channel is keyed to the selected identity for this browser session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actor?.userId, manifest, applyRemoteEdit]);

  useEffect(() => { void sendPresence('heartbeat', fieldRef.current); }, [activeTab, sendPresence]);

  const login = async (name: string) => {
    const fresh: Actor = { name, userId: crypto.randomUUID() };
    try { sessionStorage.setItem('change-plan-actor', JSON.stringify(fresh)); } catch { /* ignored */ }
    setActor(fresh);
  };

  const logout = () => {
    void sendPresence('leave');
    try { sessionStorage.removeItem('change-plan-actor'); } catch { /* ignored */ }
    setActor(null);
    setActivePeople([]);
  };

  const saveEdit = async () => {
    if (!selected || !actor) return;
    setSaving(true);
    const value = draft;
    const fs = Number(fontSize) || selected.fs;
    const now = new Date().toISOString();
    const edit: Edit = { value, fs, updatedBy: actor.name, updatedAt: now };
    const next = { ...editsRef.current, [selected.id]: edit };
    setEdits(next); editsRef.current = next;
    try { localStorage.setItem('change-plan-edits', JSON.stringify(next)); } catch { /* ignored */ }
    const fieldId = selected.id;
    const fieldLabel = `${selected.tab.toUpperCase()} · ${(manifest?.baseState[selected.id]?.value.replace(/\s+/g, ' ') ?? selected.label).slice(0, 42)}`;
    setActivity((prev) => [{ name: actor.name, label: fieldLabel, when: now }, ...prev].slice(0, 8));
    try {
      const response = await fetch('/api/changes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fieldId, value, fontSize: fs, editor: actor.name }) });
      if (!response.ok) throw new Error('offline');
      setConnection('cloud');
      notify('Đã lưu thay đổi và đồng bộ với nhóm');
    } catch {
      setConnection(process.env.NEXT_PUBLIC_SUPABASE_URL ? 'error' : 'demo');
      notify('Đã lưu trên trình duyệt này; máy khác chưa đồng bộ');
    } finally { setSaving(false); setSelected(null); fieldRef.current = undefined; void sendPresence('heartbeat'); }
  };

  const openEditor = (field: Field) => {
    setSelected(field);
    setDraft(edits[field.id]?.value ?? manifest?.baseState[field.id]?.value ?? field.value);
    setFontSize(edits[field.id]?.fs ?? manifest?.baseState[field.id]?.fs ?? field.fs);
    fieldRef.current = field.id;
    void sendPresence('heartbeat', field.id);
  };

  const resetField = async () => {
    if (!selected) return;
    const next = { ...editsRef.current };
    delete next[selected.id];
    setEdits(next); editsRef.current = next;
    try { localStorage.setItem('change-plan-edits', JSON.stringify(next)); } catch { /* ignored */ }
    const original = manifest?.baseState[selected.id] ?? { value: selected.value, fs: selected.fs };
    try {
      const response = await fetch('/api/changes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fieldId: selected.id, value: original.value, fontSize: original.fs, editor: actor?.name }) });
      if (!response.ok) throw new Error('offline');
    } catch { /* local reset still applies */ }
    setSelected(null); fieldRef.current = undefined; void sendPresence('heartbeat'); notify('Đã khôi phục nội dung gốc');
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify({ version: 1, state: editsRef.current }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const link = document.createElement('a');
    link.href = url; link.download = 'nhom3-change-plan.json'; link.click(); URL.revokeObjectURL(url);
  };
  const importJson = async (file?: File) => {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const imported = parsed.state ?? parsed;
      const next = { ...editsRef.current, ...imported };
      setEdits(next); editsRef.current = next;
      localStorage.setItem('change-plan-edits', JSON.stringify(next));
      const jobs = Object.entries(imported as Record<string, Edit>).map(([fieldId, item]) => fetch('/api/changes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fieldId, value: item.value, fontSize: item.fs, editor: actor?.name }) }));
      await Promise.allSettled(jobs);
      notify('Đã nhập nội dung');
    } catch { notify('Tệp JSON không hợp lệ'); }
  };

  const active = manifest?.tabs.find((t) => t.id === activeTab);
  const pages = useMemo(() => manifest?.pages.filter((p) => p.tab === activeTab) ?? [], [manifest, activeTab]);
  const fieldMap = useMemo(() => {
    const map: Record<string, Field[]> = {};
    for (const field of manifest?.fields ?? []) (map[field.page] ??= []).push(field);
    return map;
  }, [manifest]);
  const filteredFields = useMemo(() => {
    if (!search.trim()) return null;
    const needle = search.toLocaleLowerCase('vi');
    return new Set((manifest?.fields ?? []).filter((f) => `${edits[f.id]?.value ?? manifest?.baseState[f.id]?.value ?? f.value}`.toLocaleLowerCase('vi').includes(needle)).map((f) => f.id));
  }, [manifest, search, edits]);

  if (manifestError) return <div className="load-error">{manifestError}</div>;
  if (!actor) return <Login onLogin={login} />;
  if (!manifest) return <div className="loading-screen"><span className="loader" />Đang mở Change Plan…</div>;

  return <main className="app-shell">
    <header className="topbar">
      <div className="brand-mark">M</div>
      <div className="brand-copy"><strong>Change Plan</strong><span>NHÓM 3 · XÍ NGHIỆP M</span></div>
      <div className="top-divider" />
      <div className="workspace-label"><span className="workspace-dot" />Không gian cộng tác <span className="chevron">⌄</span></div>
      <div className="top-actions">
        <span className={`connection ${connection}`}><i />{connection === 'cloud' ? (liveConnected ? 'Đang đồng bộ' : 'Mất kết nối realtime') : connection === 'demo' ? 'Chế độ demo' : connection === 'error' ? 'Lỗi kết nối dữ liệu' : 'Đang kết nối'}</span>
        <button className="icon-action" onClick={() => window.print()} title="In bài đang mở">⌑</button>
        <button className="icon-action" onClick={exportJson} title="Xuất dữ liệu JSON">⇩</button>
        <label className="icon-action import-action" title="Nhập dữ liệu JSON">⇧<input type="file" accept="application/json,.json" onChange={(e) => { void importJson(e.target.files?.[0]); e.target.value = ''; }} /></label>
        <div className="avatar own" style={{ '--avatar': COLORS[actor.name] } as React.CSSProperties}>{actor.name[0]}</div>
        <div className="user-caption"><strong>{actor.name}</strong><span>Thành viên</span></div>
        <button className="logout" onClick={logout}>Đổi tài khoản</button>
      </div>
    </header>

    <div className="layout">
      <aside className="sidebar">
        <div className="sidebar-heading"><div><span className="eyebrow">WORKSPACE</span><h2>Change Plan</h2></div><button className="more-btn" aria-label="Tùy chọn">···</button></div>
        <div className="project-chip"><span className="project-icon">✳</span><span><b>Xí nghiệp M</b><small>Ứng dụng AI phân loại sự cố</small></span></div>
        <div className="nav-label">TÀI LIỆU <button aria-label="Thêm tài liệu">＋</button></div>
        <nav className="tab-list" aria-label="Chọn bài tập">
          {manifest.tabs.map((tab) => {
            const count = manifest.pages.filter((p) => p.tab === tab.id).length;
            const changed = Object.keys(edits).filter((id) => fieldMap[manifest.fields.find((f) => f.id === id)?.page ?? '']?.[0]?.tab === tab.id).length;
            return <button key={tab.id} className={`nav-tab ${activeTab === tab.id ? 'active' : ''}`} style={{ '--tab-color': tab.color } as React.CSSProperties} onClick={() => setActiveTab(tab.id)}>
              <span className="tab-icon">{TAB_ICONS[tab.id]}</span><span className="nav-tab-copy"><b>{tab.label}</b><small>{tab.subtitle}</small></span><span className="nav-count">{changed ? <i className="changed-count">{changed}</i> : count}</span>
            </button>;
          })}
        </nav>
        <div className="sidebar-bottom">
          <span className="nav-label">NHÓM CỦA BẠN</span>
          <div className="member-stack">{PEOPLE.map((person) => <span key={person} className={`mini-avatar ${person === actor.name ? 'selected' : ''}`} title={person} style={{ '--avatar': COLORS[person] } as React.CSSProperties}>{person[0]}</span>)}<span className="member-count">6</span></div>
          <div className="tip-card"><span>✦</span><p>Mọi thay đổi được ghi lại cùng tên người sửa để cả nhóm theo dõi.</p></div>
          <small className="sidebar-foot">CHANGE PLAN · B2—B6 + CANVAS</small>
        </div>
      </aside>

      <section className="main-column">
        <div className="breadcrumb"><span>Tài liệu</span><b>›</b><strong>{active?.label}</strong><span className="breadcrumb-tag">Đang chỉnh sửa</span></div>
        <div className="document-header">
          <div className="document-title"><div className="document-icon" style={{ '--tab-color': active?.color } as React.CSSProperties}>{TAB_ICONS[activeTab]}</div><div><h1>{active?.label} — {active?.subtitle}</h1><p>Nhóm 3 <span>·</span> Xí nghiệp M <span>·</span> {pages.length} trang</p></div></div>
          <div className="doc-actions"><button className="soft-button" onClick={() => window.print()}><span>⌑</span> In</button><button className="primary-button" onClick={exportJson}><span>⇩</span> Xuất bản sao</button></div>
        </div>
        <div className="collab-strip">
          <div className="presence-line"><span className="live-dot" /><strong>{activePeople.length ? `${activePeople.length + 1} thành viên` : 'Bạn đang làm việc'}</strong><span className="presence-separator">·</span>{connection === 'demo' || connection === 'error' ? 'Nội dung chưa đồng bộ với nhóm' : activePeople.length ? 'cùng cộng tác trực tiếp' : 'mời nhóm vào cùng chỉnh sửa'}</div>
          <div className="presence-avatars"><div className="avatar-row"><span className="avatar own" style={{ '--avatar': COLORS[actor.name] } as React.CSSProperties} title={`${actor.name} (bạn)`}>{actor.name[0]}</span>{activePeople.slice(0, 5).map((person) => <span key={person.userId} className="avatar presence-avatar" style={{ '--avatar': COLORS[person.name] ?? '#698099' } as React.CSSProperties} title={`${person.name} · ${getFieldLabel(person.fieldId)}`}>{person.name[0]}</span>)}</div>{activePeople.some((p) => p.fieldId) && <span className="editing-now">{activePeople.find((p) => p.fieldId)?.name} đang chỉnh sửa</span>}</div>
          <div className="collab-search"><span>⌕</span><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Tìm nội dung…" /><kbd>⌘ K</kbd></div>
        </div>

        <div className="document-tools"><div><span className="tool-label">TRANG</span><span className="tool-value">{pages.length} trang trong {active?.label.split(' · ')[0]}</span></div><div className="tool-right"><span className="updated-label">{Object.keys(edits).length ? `${Object.keys(edits).length} ô đã chỉnh sửa` : 'Mẫu đã điền sẵn'}</span><span className="tool-separator" /><button onClick={() => setZoom((z) => Math.max(.65, +(z - .1).toFixed(2)))} aria-label="Thu nhỏ">−</button><span className="zoom-value">{Math.round(zoom * 100)}%</span><button onClick={() => setZoom((z) => Math.min(2, +(z + .1).toFixed(2)))} aria-label="Phóng to">＋</button></div></div>
        {activeTab === 'b2' && <div className="notice"><span>✦</span><p><strong>Gợi ý:</strong> Chọn một vùng chữ trên trang để mở trình chỉnh sửa. Các mục mới được lưu theo tài khoản người dùng.</p><button onClick={() => notify('Số liệu thí điểm là mục tiêu đề xuất, chưa phải kết quả đã xác nhận.')}>Thông tin ⓘ</button></div>}
        <div className="pages-list">
          {pages.map((page) => <article className="page-card" key={page.id}>
            <div className="page-card-head"><span className="page-number">{String(page.number).padStart(2, '0')}</span><div><strong>Trang {page.number}</strong><small>{active?.subtitle}</small></div><span className="page-edit-status">{(fieldMap[page.id] ?? []).some((f) => edits[f.id]) ? 'Có thay đổi' : 'Bản gốc'}</span><button className="page-menu" title="In trang" onClick={() => window.print()}>···</button></div>
            <div className="paper-scroll"><div className={`paper ${page.tab === 'canvas' ? 'wide' : ''}`} style={{ width: `${page.w * zoom}px`, height: `${page.h * zoom}px` }}>
              <div className="paper-content" style={{ width: page.w, height: page.h, transform: `scale(${zoom})` }}>
                {/* The source canvas is preserved as a background; interactive overlay fields remain individually editable. */}
                <img className="template-image" src={page.image} alt={`${active?.label}, trang ${page.number}`} />
                {(fieldMap[page.id] ?? []).map((field) => {
                  const edit = edits[field.id];
                  const value = edit?.value ?? manifest.baseState[field.id]?.value ?? field.value;
                  const isOver = edit !== undefined || manifest.baseState[field.id] !== undefined || field.initial;
                  const editingPerson = activePeople.find((person) => person.fieldId === field.id);
                  const isSearchHit = filteredFields?.has(field.id);
                  const searchHidden = filteredFields !== null && !isSearchHit;
                  return <div key={field.id} className={`field-wrap ${isOver ? 'has-value' : ''} ${editingPerson ? 'remote-editing' : ''} ${searchHidden ? 'search-dim' : ''} ${isSearchHit ? 'search-hit' : ''}`} style={{ left: field.x, top: field.y, width: Math.max(22, field.w), height: Math.max(14, field.h) }}>
                    {isOver && (field.tab === 'b4' || field.tab === 'b5') && <span className="field-mask" aria-hidden="true" />}
                    {isOver && <span className="field-value" style={{ left: 0, top: 0, width: Math.max(field.w, 42), minHeight: Math.max(field.h, 14), fontSize: edit?.fs ?? manifest.baseState[field.id]?.fs ?? field.fs }}>{value}</span>}
                    <button className="field-hit" aria-label={`Sửa: ${value.replace(/\s+/g, ' ').slice(0, 90)}`} title={`Sửa: ${value.replace(/\s+/g, ' ').slice(0, 90)}`} onClick={() => openEditor(field)} />
                    {editingPerson && <span className="editing-tag" style={{ '--avatar': COLORS[editingPerson.name] ?? '#698099' } as React.CSSProperties}>{editingPerson.name} đang sửa</span>}
                  </div>;
                })}
              </div>
            </div></div>
            <div className="page-foot"><span><i /> Mẫu nền · Bấm vào ô để sửa</span><span>{Object.keys(edits).filter((id) => fieldMap[page.id]?.some((f) => f.id === id)).length} thay đổi lưu</span></div>
          </article>)}
        </div>
      </section>

      <aside className="activity-panel">
        <div className="activity-head"><div><span className="eyebrow">LIVE COLLABORATION</span><h2>Nhóm đang làm gì?</h2></div><span className="live-pill"><i /> LIVE</span></div>
        <div className="team-presence">
          <div className="team-title"><strong>Thành viên</strong><span>{activePeople.length + 1} đang trực tuyến</span></div>
          {[actor.name, ...activePeople.map((p) => p.name)].filter((name, index, all) => all.indexOf(name) === index).map((name) => {
            const person = activePeople.find((p) => p.name === name);
            return <div className="member-row" key={name}><span className="avatar" style={{ '--avatar': COLORS[name] ?? '#698099' } as React.CSSProperties}>{name[0]}<i /></span><span className="member-name">{name}{name === actor.name && <small> (bạn)</small>}<small>{person?.fieldId ? getFieldLabel(person.fieldId) : name === actor.name ? 'Đang xem tài liệu' : 'Đang trực tuyến'}</small></span><span className="online-mark" /> </div>;
          })}
          {PEOPLE.filter((name) => name !== actor.name && !activePeople.some((p) => p.name === name)).map((name) => <div className="member-row offline" key={name}><span className="avatar" style={{ '--avatar': COLORS[name] } as React.CSSProperties}>{name[0]}<i /></span><span className="member-name">{name}<small>Chưa tham gia</small></span><span className="offline-mark" /> </div>)}
        </div>
        <div className="activity-feed"><div className="team-title"><strong>Hoạt động gần đây</strong><button onClick={() => setActivity([])}>Xóa</button></div>
          {activity.length ? activity.slice(0, 8).map((item, index) => <div className="activity-item" key={`${item.when}-${index}`}><span className="activity-avatar" style={{ '--avatar': COLORS[item.name] ?? '#698099' } as React.CSSProperties}>{item.name[0]}</span><p><strong>{item.name}</strong> đã cập nhật một câu trả lời<small>{item.label} · {new Date(item.when).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</small></p></div>) : <div className="empty-activity"><span>↻</span><strong>Chưa có thay đổi mới</strong><small>Nhật ký chỉnh sửa sẽ xuất hiện ở đây.</small></div>}
        </div>
        <div className="activity-note"><span>✦</span><p>Các thay đổi được lưu trong lịch sử. Cả nhóm có thể tiếp tục làm việc cùng lúc.</p></div>
      </aside>
    </div>

    {selected && <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) { setSelected(null); fieldRef.current = undefined; void sendPresence('heartbeat'); } }}>
      <section className="editor-modal" role="dialog" aria-modal="true" aria-labelledby="edit-title">
        <div className="modal-top"><div><span className="eyebrow">CHỈNH SỬA NỘI DUNG</span><h2 id="edit-title">Cập nhật câu trả lời</h2></div><button onClick={() => { setSelected(null); fieldRef.current = undefined; void sendPresence('heartbeat'); }} aria-label="Đóng">×</button></div>
        <p className="edit-location"><span>⌖</span>{selected.tab.toUpperCase()} · Trang {selected.page.split('-').pop()}<small>{(manifest.baseState[selected.id]?.value.replace(/\s+/g, ' ') ?? selected.label).slice(0, 90)}</small></p>
        <textarea autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void saveEdit(); }} placeholder="Nhập nội dung…" />
        <div className="modal-controls"><label>Cỡ chữ <input type="number" min="6" max="25" step="0.5" value={fontSize} onChange={(e) => setFontSize(Number(e.target.value))} /></label><span className="editing-self"><span className="avatar" style={{ '--avatar': COLORS[actor.name] } as React.CSSProperties}>{actor.name[0]}</span>{actor.name} đang chỉnh sửa</span><button className="reset-button" onClick={() => void resetField()}>Khôi phục</button><button className="cancel-button" onClick={() => { setSelected(null); fieldRef.current = undefined; void sendPresence('heartbeat'); }}>Hủy</button><button className="save-button" onClick={() => void saveEdit()} disabled={saving}>{saving ? 'Đang lưu…' : 'Lưu thay đổi'}</button></div>
        <div className="modal-hint">Nhấn <kbd>⌘</kbd> + <kbd>Enter</kbd> để lưu nhanh</div>
      </section>
    </div>}
    {toast && <div className="toast"><span>✓</span>{toast}</div>}
  </main>;
}

function Login({ onLogin }: { onLogin: (name: string) => void }) {
  return <main className="login-screen">
    <div className="login-decoration deco-one" /><div className="login-decoration deco-two" />
    <header className="login-top"><div className="brand-mark">M</div><div className="brand-copy"><strong>Change Plan</strong><span>NHÓM 3 · XÍ NGHIỆP M</span></div><span className="login-version">KHÔNG GIAN CỘNG TÁC</span></header>
    <section className="login-card"><div className="login-kicker"><span>✳</span> MỘT KHÔNG GIAN CHUNG</div><h1>Chọn tài khoản<br />để bắt đầu.</h1><p className="login-subtitle">Chào mừng bạn đến với Change Plan của Nhóm 3. Chọn tên của bạn để vào tài liệu và cộng tác trực tiếp với cả nhóm.</p>
      <div className="account-grid">{PEOPLE.map((name, index) => <button className="account-card" key={name} onClick={() => onLogin(name)}><span className="account-avatar" style={{ '--avatar': COLORS[name] } as React.CSSProperties}>{name[0]}<i /></span><span className="account-copy"><strong>{name}</strong><small>Thành viên nhóm</small></span><span className="account-arrow">↗</span></button>)}</div>
      <div className="login-foot"><span className="secure-icon">⌑</span><span>Nhật ký lưu thay đổi theo tên thành viên<br /><small>Chỉ chọn tài khoản của bạn để vào không gian làm việc.</small></span></div>
    </section>
    <footer className="login-footer"><span>CHANGE PLAN</span><span>AI hỗ trợ phân loại sự cố mạng</span><span>NHÓM 3 · 2026</span></footer>
  </main>;
}
