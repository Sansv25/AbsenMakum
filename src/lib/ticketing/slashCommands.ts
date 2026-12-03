import type { SupabaseClient } from '@supabase/supabase-js';
import type { Ticket } from './types';

export interface SlashCommandItem {
  id: string;
  command: string;
  label: string;
  text: string;
}

export const SLASH_COMMANDS_SETTING_KEY = 'chat_slash_commands';

export const DEFAULT_SLASH_COMMANDS: SlashCommandItem[] = [
  {
    id: 'default-tunggu',
    command: 'tunggu',
    label: 'Konfirmasi Masih Menunggu',
    text: 'Baik, saat ini saya masih menunggu',
  },
  {
    id: 'default-nohp',
    command: 'nohp',
    label: 'Info Nomor Telepon Aktif',
    text: 'Nomor telepon yang terdaftar dan dapat dihubungi adalah {no_hp}.',
  },
  {
    id: 'default-restart',
    command: 'restart',
    label: 'Sudah Restart Modem',
    text: 'Sudah dicoba matikan dan restart modem beberapa menit namun kendala masih sama ya Kak.',
  },
  {
    id: 'default-foto',
    command: 'foto',
    label: 'Foto Belum Bisa Dilampirkan',
    text: 'Untuk lampiran foto modem saat ini belum dapat kami lampirkan ya Kak. Mohon bantuannya untuk diproses laporan gangguannya.',
  },
  {
    id: 'default-salam',
    command: 'salam',
    label: 'Salam Penutup Selesai',
    text: 'Baik Kak, sudah cukup dan tidak ada lagi. Terima kasih banyak atas bantuannya!',
  },
];

/** Normalizes slash command trigger keyword (lowercase, no leading slash or spaces). */
export function sanitizeSlashCommandName(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^\/+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 32);
}

/** Parses ticketing_settings.chat_slash_commands safely, returning defaults if unconfigured. */
export function parseSlashCommandsSetting(rawValue: unknown): SlashCommandItem[] {
  if (rawValue === null || rawValue === undefined) {
    return DEFAULT_SLASH_COMMANDS;
  }

  let parsed = rawValue;
  if (typeof rawValue === 'string') {
    try {
      parsed = JSON.parse(rawValue);
    } catch {
      return DEFAULT_SLASH_COMMANDS;
    }
  }

  if (!Array.isArray(parsed)) {
    return DEFAULT_SLASH_COMMANDS;
  }

  return parsed
    .map((item, idx) => {
      const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      const command = sanitizeSlashCommandName(String(obj.command || ''));
      const text = String(obj.text || '').trim();
      const label = String(obj.label || '').trim() || `/${command}`;
      if (!command || !text) return null;
      return {
        id: String(obj.id || `cmd-${command}-${idx}`),
        command,
        label,
        text,
      };
    })
    .filter((item): item is SlashCommandItem => Boolean(item));
}

/** Expands optional customer placeholders inside a slash command template. */
export function applySlashPlaceholders(template: string, ticket?: Partial<Ticket> | null): string {
  if (!ticket) return template;
  const phoneDisplay =
    ticket.phone && ticket.alt_phone
      ? `${ticket.phone} / ${ticket.alt_phone}`
      : ticket.phone || ticket.alt_phone || '-';

  return template
    .replace(/\{nama\}/gi, ticket.name || '')
    .replace(/\{id_pelanggan\}/gi, ticket.customer_id || '')
    .replace(/\{id_pln\}/gi, ticket.pln_id || '')
    .replace(/\{no_hp\}/gi, phoneDisplay)
    .replace(/\{keluhan\}/gi, ticket.complaint || '');
}

export async function fetchSlashCommands(supabase: SupabaseClient): Promise<SlashCommandItem[]> {
  const { data } = await supabase
    .from('ticketing_settings')
    .select('value')
    .eq('key', SLASH_COMMANDS_SETTING_KEY)
    .maybeSingle();

  return parseSlashCommandsSetting(data?.value ?? null);
}

export async function saveSlashCommands(
  supabase: SupabaseClient,
  commands: SlashCommandItem[]
): Promise<SlashCommandItem[]> {
  const seen = new Set<string>();
  const cleaned: SlashCommandItem[] = [];

  for (const item of commands) {
    const command = sanitizeSlashCommandName(item.command);
    const text = (item.text || '').trim();
    if (!command || !text || seen.has(command)) continue;
    seen.add(command);
    cleaned.push({
      id: item.id || `cmd-${command}-${Date.now()}`,
      command,
      label: (item.label || '').trim() || `/${command}`,
      text,
    });
  }

  const { error } = await supabase.from('ticketing_settings').upsert({
    key: SLASH_COMMANDS_SETTING_KEY,
    value: cleaned,
    updated_at: new Date().toISOString(),
  });

  if (error) {
    throw new Error(error.message);
  }

  return cleaned;
}
