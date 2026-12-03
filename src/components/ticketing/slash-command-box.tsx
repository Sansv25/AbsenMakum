'use client';

import { useEffect, useState, useRef, useMemo } from 'react';
import Link from 'next/link';
import { Slash, Plus, X, Check, Settings, Sparkles } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import type { Ticket } from '@/lib/ticketing/types';
import {
  SlashCommandItem,
  DEFAULT_SLASH_COMMANDS,
  SLASH_COMMANDS_SETTING_KEY,
  applySlashPlaceholders,
  fetchSlashCommands,
  saveSlashCommands,
  sanitizeSlashCommandName,
} from '@/lib/ticketing/slashCommands';

interface ActiveSlashMatch {
  start: number;
  end: number;
  query: string;
}

function findSlashMatch(value: string, cursorPos: number): ActiveSlashMatch | null {
  const pos = Math.max(0, Math.min(cursorPos, value.length));
  const beforeCursor = value.slice(0, pos);
  const match = beforeCursor.match(/(?:^|\s)(\/([^\s/]*))$/);
  if (!match) return null;
  const fullSlashToken = match[1];
  const query = match[2] || '';
  const start = pos - fullSlashToken.length;
  return { start, end: pos, query };
}

interface SlashCommandBoxProps {
  value: string;
  onChange: (nextValue: string) => void;
  ticket?: Partial<Ticket> | null;
  multiline?: boolean;
  rows?: number;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  showSlashTrigger?: boolean;
}

export function SlashCommandBox({
  value,
  onChange,
  ticket,
  multiline = false,
  rows = 4,
  placeholder,
  className = '',
  disabled = false,
  showSlashTrigger = true,
}: SlashCommandBoxProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [commands, setCommands] = useState<SlashCommandItem[]>(DEFAULT_SLASH_COMMANDS);
  const [cursorPos, setCursorPos] = useState<number>(0);
  const [dismissed, setDismissed] = useState(false);
  const [forceOpen, setForceOpen] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);

  // Quick-add modal state
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newCmd, setNewCmd] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newText, setNewText] = useState('');
  const [savingNew, setSavingNew] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  useEffect(() => {
    const supabase = createClient();
    let mounted = true;

    fetchSlashCommands(supabase)
      .then((list) => {
        if (mounted) setCommands(list);
      })
      .catch(() => {});

    const channel = supabase
      .channel(`slash-commands-sync-${Math.random().toString(36).slice(2, 8)}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'ticketing_settings', filter: `key=eq.${SLASH_COMMANDS_SETTING_KEY}` },
        () => {
          fetchSlashCommands(supabase)
            .then((list) => {
              if (mounted) setCommands(list);
            })
            .catch(() => {});
        }
      )
      .subscribe();

    return () => {
      mounted = false;
      supabase.removeChannel(channel);
    };
  }, []);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setForceOpen(false);
        setDismissed(true);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const activeMatch = useMemo(() => findSlashMatch(value, cursorPos), [value, cursorPos]);
  const isOpen = !disabled && !addModalOpen && (forceOpen || (Boolean(activeMatch) && !dismissed));

  const filteredCommands = useMemo(() => {
    const q = (activeMatch?.query || '').toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) =>
        c.command.toLowerCase().includes(q) ||
        c.label.toLowerCase().includes(q) ||
        c.text.toLowerCase().includes(q)
    );
  }, [commands, activeMatch]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [activeMatch?.query, forceOpen, commands.length]);

  const focusField = (pos?: number) => {
    requestAnimationFrame(() => {
      const el = multiline ? textareaRef.current : inputRef.current;
      if (!el) return;
      el.focus();
      if (typeof pos === 'number') {
        el.setSelectionRange(pos, pos);
        setCursorPos(pos);
      }
    });
  };

  const applyCommand = (item: SlashCommandItem) => {
    const resolved = applySlashPlaceholders(item.text, ticket);
    let nextValue = '';
    let nextCursor = 0;

    if (activeMatch) {
      const before = value.slice(0, activeMatch.start);
      const after = value.slice(activeMatch.end);
      nextValue = `${before}${resolved}${after}`;
      nextCursor = before.length + resolved.length;
    } else {
      const prefix = value && !/\s$/.test(value) ? `${value} ` : value;
      nextValue = `${prefix}${resolved}`;
      nextCursor = nextValue.length;
    }

    onChange(nextValue);
    setForceOpen(false);
    setDismissed(true);
    focusField(nextCursor);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (!isOpen) return;

    if (e.key === 'ArrowDown') {
      if (filteredCommands.length === 0) return;
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % filteredCommands.length);
      return;
    }
    if (e.key === 'ArrowUp') {
      if (filteredCommands.length === 0) return;
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + filteredCommands.length) % filteredCommands.length);
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      if (filteredCommands.length > 0) {
        e.preventDefault();
        const chosen = filteredCommands[selectedIndex] || filteredCommands[0];
        if (chosen) applyCommand(chosen);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setForceOpen(false);
      setDismissed(true);
    }
  };

  const handleInputChange = (nextVal: string, nextCursor: number | null) => {
    setForceOpen(false);
    setDismissed(false);
    setCursorPos(nextCursor ?? nextVal.length);
    onChange(nextVal);
  };

  const syncCursor = (target: HTMLInputElement | HTMLTextAreaElement) => {
    setCursorPos(target.selectionStart ?? target.value.length);
  };

  const handleOpenQuickAdd = () => {
    setNewCmd(activeMatch?.query ? sanitizeSlashCommandName(activeMatch.query) : '');
    setNewLabel('');
    setNewText('');
    setAddError(null);
    setForceOpen(false);
    setAddModalOpen(true);
  };

  const handleSaveNewSlash = async () => {
    const cleanCmd = sanitizeSlashCommandName(newCmd);
    const cleanText = newText.trim();
    if (!cleanCmd) {
      setAddError('Nama perintah slash wajib diisi (contoh: tunggu, foto, nohp).');
      return;
    }
    if (!cleanText) {
      setAddError('Isi template balasan wajib diisi.');
      return;
    }
    if (commands.some((c) => c.command === cleanCmd)) {
      setAddError(`Perintah /${cleanCmd} sudah ada.`);
      return;
    }

    setSavingNew(true);
    setAddError(null);
    try {
      const supabase = createClient();
      const newItem: SlashCommandItem = {
        id: `cmd-${cleanCmd}-${Date.now()}`,
        command: cleanCmd,
        label: newLabel.trim() || `/${cleanCmd}`,
        text: cleanText,
      };
      const updated = await saveSlashCommands(supabase, [...commands, newItem]);
      setCommands(updated);
      setAddModalOpen(false);
      applyCommand(newItem);
    } catch (err: unknown) {
      setAddError(err instanceof Error ? err.message : 'Gagal menyimpan slash command');
    } finally {
      setSavingNew(false);
    }
  };

  return (
    <div ref={containerRef} className="relative flex-1 min-w-0">
      {/* Popup Autocomplete Slash Command */}
      {isOpen && (
        <div className="absolute bottom-full left-0 right-0 mb-2 z-40 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
          <div className="px-3.5 py-2 border-b border-slate-100 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-800/70 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200">
              <Slash className="w-3.5 h-3.5 text-blue-500" />
              <span>Template Balas Cepat</span>
              {activeMatch?.query && (
                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300">
                  /{activeMatch.query}
                </span>
              )}
            </div>
            <Link
              href="/ticketing/settings#slash-commands"
              className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400 transition"
            >
              <Settings className="w-3 h-3" />
              <span>Pengaturan</span>
            </Link>
          </div>

          <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
            {filteredCommands.length === 0 ? (
              <div className="px-4 py-4 text-center text-xs text-slate-500 dark:text-slate-400">
                Tidak ada slash yang cocok dengan <code className="font-mono text-blue-600 dark:text-blue-400">/{activeMatch?.query || ''}</code>.
              </div>
            ) : (
              filteredCommands.map((item, idx) => {
                const isSelected = idx === selectedIndex;
                const previewText = applySlashPlaceholders(item.text, ticket);
                return (
                  <button
                    key={item.id || item.command}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => applyCommand(item)}
                    className={`w-full text-left px-3.5 py-2.5 flex items-start justify-between gap-3 transition cursor-pointer ${
                      isSelected
                        ? 'bg-blue-50 dark:bg-blue-950/60'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-xs font-bold text-blue-600 dark:text-blue-400">
                          /{item.command}
                        </span>
                        <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                          {item.label}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2 whitespace-pre-wrap">
                        {previewText}
                      </p>
                    </div>
                    {isSelected && (
                      <span className="shrink-0 text-[10px] font-semibold text-blue-600 dark:text-blue-400 bg-blue-100 dark:bg-blue-900/60 px-1.5 py-0.5 rounded mt-0.5">
                        Enter
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>

          <div className="px-3.5 py-2 border-t border-slate-100 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-800/70 flex items-center justify-between gap-2">
            <span className="text-[10px] text-slate-400 hidden sm:inline">
              ↑↓ Pilih • Enter/Tab Pakai • Esc Tutup
            </span>
            <button
              type="button"
              onClick={handleOpenQuickAdd}
              className="ml-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold transition cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              <span>Tambah Slash</span>
            </button>
          </div>
        </div>
      )}

      {/* Field Input / Textarea */}
      <div className="relative flex items-center">
        {multiline ? (
          <textarea
            ref={textareaRef}
            rows={rows}
            disabled={disabled}
            value={value}
            onChange={(e) => handleInputChange(e.target.value, e.target.selectionStart)}
            onClick={(e) => syncCursor(e.currentTarget)}
            onKeyUp={(e) => syncCursor(e.currentTarget)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className={`${className} ${showSlashTrigger ? 'pr-10' : ''}`}
          />
        ) : (
          <input
            ref={inputRef}
            type="text"
            disabled={disabled}
            value={value}
            onChange={(e) => handleInputChange(e.target.value, e.target.selectionStart)}
            onClick={(e) => syncCursor(e.currentTarget)}
            onKeyUp={(e) => syncCursor(e.currentTarget)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className={`${className} ${showSlashTrigger ? 'pr-10' : ''}`}
          />
        )}

        {showSlashTrigger && !disabled && (
          <button
            type="button"
            onClick={() => {
              setDismissed(false);
              setForceOpen((prev) => !prev);
              focusField();
            }}
            title="Pilih atau tambah template slash (/)"
            className={`absolute right-2 ${multiline ? 'top-2.5' : 'top-1/2 -translate-y-1/2'} w-7 h-7 rounded-lg flex items-center justify-center text-xs font-mono font-bold transition cursor-pointer ${
              isOpen
                ? 'bg-blue-600 text-white'
                : 'bg-slate-200/70 dark:bg-slate-700/80 text-slate-600 dark:text-slate-300 hover:bg-blue-100 hover:text-blue-700 dark:hover:bg-blue-900/60 dark:hover:text-blue-300'
            }`}
          >
            /
          </button>
        )}
      </div>

      {/* Modal Tambah Slash Cepat Langsung dari Chat */}
      {addModalOpen && (
        <div
          onClick={() => {
            if (!savingNew) setAddModalOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-3xl shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-blue-100 dark:bg-blue-900/50 text-blue-600 dark:text-blue-400">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Tambah Slash Command Baru
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Otomatis tersimpan ke Pengaturan & siap dipakai tim.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                disabled={savingNew}
                className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5">
              {addError && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 font-semibold">
                  {addError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Perintah Slash
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 font-mono text-xs font-bold text-blue-500">
                      /
                    </span>
                    <input
                      type="text"
                      value={newCmd}
                      onChange={(e) => setNewCmd(e.target.value)}
                      placeholder="tunggu"
                      className="w-full pl-6 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Judul Singkat
                  </label>
                  <input
                    type="text"
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    placeholder="Masih menunggu antrean"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Isi Pesan Template
                </label>
                <textarea
                  rows={3}
                  value={newText}
                  onChange={(e) => setNewText(e.target.value)}
                  placeholder="Tulis balasan yang otomatis terisi saat mengetik /perintah..."
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {['{nama}', '{id_pelanggan}', '{id_pln}', '{no_hp}', '{keluhan}'].map((ph) => (
                    <button
                      key={ph}
                      type="button"
                      onClick={() => setNewText((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${ph}`)}
                      className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-blue-100 dark:hover:bg-blue-900/50 text-slate-600 dark:text-slate-300 transition cursor-pointer"
                    >
                      +{ph}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                disabled={savingNew}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleSaveNewSlash}
                disabled={savingNew}
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{savingNew ? 'Menyimpan...' : 'Simpan & Pakai'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
