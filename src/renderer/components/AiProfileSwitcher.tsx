import React, { useEffect, useState } from 'react';
import { Loader2, Zap } from 'lucide-react';
import type { AiProfile } from '@shared/types';

interface AiProfileSwitcherProps {
  compact?: boolean;
  onActivated?: (profile: AiProfile) => void | Promise<void>;
}

/** One-select profile activation for the app header and Agent Hub. */
export const AiProfileSwitcher: React.FC<AiProfileSwitcherProps> = ({ compact = false, onActivated }) => {
  const [profiles, setProfiles] = useState<AiProfile[]>([]);
  const [activeId, setActiveId] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  const refresh = async () => {
    if (typeof window.pwControlCenter?.listAiProfiles !== 'function') return;
    try {
      const next = await window.pwControlCenter.listAiProfiles();
      setProfiles(next);
      setActiveId(next.find((profile) => profile.active)?.id || '');
    } catch {
      // Older bridges may not yet support saved profiles; leave the rest of the UI usable.
    }
  };

  useEffect(() => { void refresh(); }, []);

  const activate = async (id: string) => {
    if (!id || id === activeId || typeof window.pwControlCenter?.activateAiProfile !== 'function') return;
    const profile = profiles.find((item) => item.id === id);
    if (!profile) return;
    setBusy(true);
    setNotice('');
    try {
      const settings = await window.pwControlCenter.activateAiProfile(id);
      setActiveId(settings.activeAiProfileId || id);
      await refresh();
      setNotice(`Using ${profile.name}`);
      await onActivated?.(profile);
    } catch (error: any) {
      setNotice(error?.message || 'Profile activation failed.');
    } finally {
      setBusy(false);
    }
  };

  if (!profiles.length) return null;
  const current = profiles.find((profile) => profile.id === activeId);
  return (
    <label className={`inline-flex min-w-0 items-center gap-1.5 rounded-lg border border-pw-border bg-pw-navy/80 ${compact ? 'px-2 py-1' : 'px-2.5 py-1.5'}`} title={notice || 'Switch the saved AI profile'} data-testid="ai-profile-switcher">
      {busy ? <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-300" /> : <Zap className="h-3 w-3 shrink-0 text-indigo-300" />}
      {!compact && <span className="hidden text-[9px] font-semibold uppercase tracking-wider text-slate-500 sm:inline">AI</span>}
      <select
        value={activeId}
        disabled={busy}
        onChange={(event) => void activate(event.target.value)}
        aria-label="Active AI profile"
        data-testid="ai-profile-switch-select"
        className="max-w-[150px] min-w-[96px] cursor-pointer truncate bg-transparent text-[10px] font-semibold text-slate-200 outline-none disabled:opacity-50"
      >
        {profiles.map((profile) => <option key={profile.id} value={profile.id} className="bg-pw-navy text-white">{profile.name}{profile.fallback ? ' · fallback' : ''}</option>)}
      </select>
      {current?.fallback && <span className="hidden rounded bg-amber-500/10 px-1 text-[8px] text-amber-200 md:inline">fallback</span>}
    </label>
  );
};

export default AiProfileSwitcher;
