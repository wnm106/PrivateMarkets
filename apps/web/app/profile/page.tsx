'use client';

import { useEffect, useState } from 'react';
import { supabaseBrowserClient } from '@/lib/supabase-browser';
import { graphqlClient, ME_QUERY, UPDATE_PROFILE_MUTATION } from '@/lib/graphql';
import { signOutAndRedirect } from '@/components/layout/UserMenu';
import { CHAT_VOICES, MAX_CHAT_INSTRUCTIONS, isChatVoice, type ChatVoice } from '@/lib/chat-voice';

interface MeData {
  id: string;
  email: string | null;
  displayName: string | null;
  chatVoice: string;
  chatInstructions: string | null;
  isTenantAdmin: boolean;
  clients: { id: string; clientName: string }[];
}

export default function ProfilePage() {
  const [me, setMe] = useState<MeData | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [chatVoice, setChatVoice] = useState<ChatVoice>('business');
  const [chatInstructions, setChatInstructions] = useState('');
  const [savingChat, setSavingChat] = useState(false);
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [provider, setProvider] = useState<string>('email');
  const [saving, setSaving] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);

  const loadMe = async () => {
    const result = await graphqlClient.query(ME_QUERY, {}, { requestPolicy: 'network-only' }).toPromise();
    const m = result.data?.me ?? null;
    setMe(m);
    if (m) {
      setDisplayName(m.displayName ?? '');
      setChatVoice(isChatVoice(m.chatVoice) ? m.chatVoice : 'business');
      setChatInstructions(m.chatInstructions ?? '');
    }
    const { data } = await supabaseBrowserClient().auth.getUser();
    setProvider(data.user?.app_metadata?.provider ?? 'email');
  };

  useEffect(() => {
    loadMe();
  }, []);

  const saveName = async () => {
    if (!me) return;
    setSaving(true);
    setMsg(null);
    try {
      const result = await graphqlClient
        .mutation(UPDATE_PROFILE_MUTATION, { input: { displayName: displayName.trim() || null } })
        .toPromise();
      
      const updateResult = result.data?.updateProfile;
      
      if (result.error) {
        setMsg({ kind: 'err', text: result.error.message });
        return;
      }
      
      if (!updateResult?.success) {
        const errorMsg = updateResult?.errors?.[0]?.message ?? 'Failed to save profile';
        setMsg({ kind: 'err', text: errorMsg });
        return;
      }
      
      // Update local state with the returned profile data
      if (updateResult.profile) {
        setMe(prev => prev ? { ...prev, displayName: updateResult.profile.displayName } : prev);
      }
      
      // Re-fetch from GraphQL to confirm persistence
      await loadMe();
      
      setMsg({ kind: 'ok', text: 'Profile updated.' });
      window.dispatchEvent(new Event('profile-updated'));
    } catch (err) {
      setMsg({ kind: 'err', text: err instanceof Error ? err.message : 'Unknown error' });
    } finally {
      setSaving(false);
      setTimeout(() => setMsg(null), 3000);
    }
  };

  const saveChat = async () => {
    setSavingChat(true);
    setMsg(null);
    try {
      const result = await graphqlClient
        .mutation(UPDATE_PROFILE_MUTATION, { input: { chatVoice, chatInstructions } })
        .toPromise();
      const updateResult = result.data?.updateProfile;
      if (result.error || !updateResult?.success) {
        setMsg({ kind: 'err', text: result.error?.message ?? updateResult?.errors?.[0]?.message ?? 'Failed to save assistant settings' });
        return;
      }
      setMsg({ kind: 'ok', text: 'Assistant settings saved. They apply to your next message.' });
    } catch (err) {
      setMsg({ kind: 'err', text: err instanceof Error ? err.message : 'Unknown error' });
    } finally {
      setSavingChat(false);
      setTimeout(() => setMsg(null), 3000);
    }
  };

  const savePassword = async () => {
    setSavingPassword(true);
    setMsg(null);
    try {
      const { error } = await supabaseBrowserClient().auth.updateUser({ password });
      if (error) {
        setMsg({ kind: 'err', text: error.message });
        return;
      }
      setPassword('');
      setMsg({ kind: 'ok', text: 'Password changed.' });
    } finally {
      setSavingPassword(false);
      setTimeout(() => setMsg(null), 3000);
    }
  };

  const input =
    'w-full px-3 py-2 bg-surface border border-line rounded text-[13px] text-ink';
  const btn = 'px-4 py-2 rounded text-[13px] font-medium bg-[var(--accent-2)] text-white disabled:opacity-50 disabled:cursor-not-allowed';

  if (!me) return <div className="p-8 text-ink-3">Loading…</div>;

  return (
    <div className="max-w-xl mx-auto space-y-8 text-ink">
      <div className="page-title">Manage profile</div>
      {msg && (
        <div className={msg.kind === 'ok' ? 'text-green-600 text-[13px]' : 'text-red-600 text-[13px]'}>{msg.text}</div>
      )}

      <section className="space-y-3">
        <label className="block text-[11px] text-ink-3">Email</label>
        <input className={input} value={me.email ?? ''} disabled />
        <label className="block text-[11px] text-ink-3">Display name</label>
        <input className={input} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        <button className={btn} onClick={saveName} disabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </section>

      <section className="space-y-3">
        <div className="text-[13px] font-medium">Assistant</div>
        <div className="text-[11px] text-ink-3">Voice</div>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Assistant voice">
          {CHAT_VOICES.map((voice) => (
            <button
              key={voice.id}
              type="button"
              role="radio"
              aria-checked={chatVoice === voice.id}
              title={voice.hint}
              onClick={() => setChatVoice(voice.id)}
              className={`px-3 py-1.5 rounded border text-[13px] ${chatVoice === voice.id ? 'bg-[var(--accent-2)] text-white border-transparent' : 'border-line text-ink-2 hover:bg-bg-alt'}`}
            >
              {voice.label}
            </button>
          ))}
        </div>
        <div className="text-[12px] text-ink-3">{CHAT_VOICES.find((voice) => voice.id === chatVoice)?.hint}</div>
        <label className="block text-[11px] text-ink-3" htmlFor="chat-instructions">Chat instructions</label>
        <textarea
          id="chat-instructions"
          className={input}
          rows={6}
          maxLength={MAX_CHAT_INSTRUCTIONS}
          value={chatInstructions}
          placeholder="Tell the assistant who you are, what you focus on and how you like answers. For example: I am a portfolio analyst covering private credit. Lead with exposure and changes since last quarter."
          onChange={(e) => setChatInstructions(e.target.value)}
        />
        <div className="text-[12px] text-ink-3">{chatInstructions.length}/{MAX_CHAT_INSTRUCTIONS} · Sent to the assistant with every message you write. Only you can see or change this.</div>
        <button className={btn} onClick={saveChat} disabled={savingChat}>
          {savingChat ? 'Saving…' : 'Save assistant settings'}
        </button>
      </section>

      <section className="space-y-2">
        <div className="text-[11px] text-ink-3">Organizations</div>
        {me.clients.length === 0 ? (
          <div className="text-[13px] text-ink-2">None</div>
        ) : (
          <ul className="text-[13px] text-ink-2 list-disc pl-5">
            {me.clients.map((c) => <li key={c.id}>{c.clientName}</li>)}
          </ul>
        )}
        {me.isTenantAdmin && <div className="text-[11px] text-accent">tapestr.ai tenant admin</div>}
      </section>

      {provider === 'email' && (
        <section className="space-y-3">
          <label className="block text-[11px] text-ink-3">New password</label>
          <input
            className={input}
            type="password"
            value={password}
            minLength={8}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button className={btn} onClick={savePassword} disabled={savingPassword || password.length < 8}>
            {savingPassword ? 'Changing…' : 'Change password'}
          </button>
        </section>
      )}

      <button className="px-4 py-2 rounded text-[13px] border border-line text-ink-2 hover:bg-bg-alt transition-colors" onClick={signOutAndRedirect}>
        Sign out
      </button>
    </div>
  );
}
