'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import {
  Bell,
  Check,
  X,
  Loader2,
  Edit2,
  Eye,
  Clock,
  ExternalLink,
  MessageSquare,
} from 'lucide-react';
import type { Ticket, PendingAiReplyDraft } from '@/lib/ticketing/types';
import { formatTimeWITA } from '@/lib/ticketing/format';
import { SlashCommandBox } from '@/components/ticketing/slash-command-box';

interface DraftApprovalModalProps {
  draft: PendingAiReplyDraft | null;
  ticket?: Ticket;
  editedText: string;
  onTextChange: (text: string) => void;
  onApprove: () => Promise<void> | void;
  onReject: () => Promise<void> | void;
  onClose: () => void;
  processing: boolean;
  hideTicketLink?: boolean;
}

function DraftApprovalModal({
  draft,
  ticket,
  editedText,
  onTextChange,
  onApprove,
  onReject,
  onClose,
  processing,
  hideTicketLink = false,
}: DraftApprovalModalProps) {
  useEffect(() => {
    if (!draft) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !processing) onClose();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [draft, processing, onClose]);

  if (!draft) return null;

  return (
    <div
      onClick={() => {
        if (!processing) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-xs animate-fade-in"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-2xl bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800/80 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header Popup */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-amber-200/80 dark:border-amber-800/50 bg-gradient-to-r from-amber-50 to-orange-50 dark:from-amber-950/50 dark:to-orange-950/30">
          <div className="flex items-start gap-3 min-w-0">
            <div className="p-2.5 rounded-xl bg-amber-100 dark:bg-amber-900/70 text-amber-700 dark:text-amber-300 shrink-0">
              <Bell className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm sm:text-base font-bold text-amber-950 dark:text-amber-100">
                  Detail Draf Balasan AI
                </h3>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-200 dark:bg-amber-900/90 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
                  Perlu Approval Admin
                </span>
              </div>
              <p className="text-xs text-amber-900/90 dark:text-amber-300 mt-0.5 break-words">
                Pelanggan: <strong className="font-bold">{draft.customer_name}</strong>
                {ticket?.customer_id && (
                  <span className="ml-1.5 font-mono text-[11px] opacity-80">
                    ({ticket.customer_id})
                  </span>
                )}
              </p>
              <div className="flex items-center gap-2 flex-wrap mt-1">
                {draft.runner_label && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-200/70 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200">
                    🤖 {draft.runner_label}
                  </span>
                )}
                {draft.created_at && (
                  <span className="inline-flex items-center gap-1 text-[10px] text-amber-800/80 dark:text-amber-400">
                    <Clock className="h-3 w-3" />
                    {formatTimeWITA(draft.created_at)} WITA
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!hideTicketLink && (
              <Link
                href={`/ticketing/${draft.ticket_id}`}
                className="px-2.5 py-1.5 rounded-xl text-[11px] font-semibold bg-white/80 dark:bg-slate-800 hover:bg-white dark:hover:bg-slate-700 text-amber-900 dark:text-amber-200 border border-amber-200 dark:border-slate-700 inline-flex items-center gap-1 transition"
                title="Buka halaman detail tiket"
              >
                <span>Buka Tiket</span>
                <ExternalLink className="h-3 w-3" />
              </Link>
            )}
            <button
              type="button"
              onClick={onClose}
              disabled={processing}
              className="w-8 h-8 rounded-full flex items-center justify-center text-amber-800/70 dark:text-amber-300 hover:bg-amber-200/50 dark:hover:bg-slate-800 transition disabled:opacity-50"
              aria-label="Tutup popup"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body Popup */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {ticket?.complaint && (
            <div className="text-xs bg-slate-50 dark:bg-slate-800/60 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300">
              <span className="font-bold text-slate-500 dark:text-slate-400 uppercase text-[10px] tracking-wider block mb-0.5">
                Keluhan Pelanggan:
              </span>
              <span className="line-clamp-2">{ticket.complaint}</span>
            </div>
          )}

          <div>
            <span className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider block mb-1.5">
              Pertanyaan / Pesan Masuk dari CS ICONNET:
            </span>
            <div className="text-xs font-medium text-gray-800 dark:text-slate-200 bg-gray-50 dark:bg-slate-800/80 p-3.5 rounded-xl border border-gray-200 dark:border-slate-700 italic leading-relaxed whitespace-pre-wrap">
              &ldquo;{draft.incoming_text}&rdquo;
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[10px] font-bold text-gray-700 dark:text-slate-300 uppercase tracking-wider flex items-center gap-1">
                <Edit2 className="h-3 w-3 text-amber-600" />
                Draf Jawaban AI (Bisa diedit sebelum dikirim):
              </span>
              <span className="text-[10px] text-gray-400 dark:text-slate-500">
                Pastikan data sudah akurat
              </span>
            </div>
            <SlashCommandBox
              multiline
              rows={4}
              value={editedText}
              onChange={onTextChange}
              ticket={ticket}
              className="w-full p-3.5 rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500 transition leading-relaxed"
              placeholder="Tulis atau koreksi draf balasan untuk Instagram... (ketik / untuk template cepat)"
            />
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={processing}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold text-gray-600 dark:text-slate-400 hover:bg-gray-200/70 dark:hover:bg-slate-800 transition disabled:opacity-50"
          >
            Tutup
          </button>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={async () => {
                await onReject();
                onClose();
              }}
              disabled={processing}
              className="px-4 py-2 rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:border-rose-300 dark:hover:border-rose-800 text-gray-700 dark:text-slate-200 hover:text-rose-700 dark:hover:text-rose-300 text-xs font-semibold transition flex items-center gap-1.5 disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
              <span>Tolak Draf</span>
            </button>

            <button
              type="button"
              onClick={async () => {
                await onApprove();
                onClose();
              }}
              disabled={processing || !editedText.trim()}
              className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {processing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Mengirim ke IG...</span>
                </>
              ) : (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Setujui &amp; Kirim ke Instagram</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface TicketAiApprovalListProps {
  drafts: PendingAiReplyDraft[];
  tickets?: Ticket[];
  editedTexts: Record<string, string>;
  onTextChange: (ticketId: string, text: string) => void;
  onApprove: (ticketId: string) => Promise<void> | void;
  onReject: (ticketId: string) => Promise<void> | void;
  processingTicketId: string | null;
}

/**
 * Tampilan awal berupa LIST ringkas daftar draf AI yang menunggu persetujuan.
 * Saat item/tombol ditekan, muncul popup detail chat untuk review, edit, dan approve/kirim.
 */
export function TicketAiApprovalList({
  drafts,
  tickets = [],
  editedTexts,
  onTextChange,
  onApprove,
  onReject,
  processingTicketId,
}: TicketAiApprovalListProps) {
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);

  if (!drafts || drafts.length === 0) return null;

  const selectedDraft = selectedTicketId
    ? drafts.find((d) => d.ticket_id === selectedTicketId) ?? null
    : null;
  const selectedTicket = selectedDraft
    ? tickets.find((t) => t.id === selectedDraft.ticket_id)
    : undefined;

  return (
    <>
      <div className="bg-gradient-to-r from-amber-50 to-orange-50/80 dark:from-amber-950/40 dark:to-orange-950/30 border-2 border-amber-300 dark:border-amber-800/80 rounded-2xl shadow-sm overflow-hidden">
        {/* Header Ringkas */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3 border-b border-amber-200/80 dark:border-amber-800/50">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300 shrink-0">
              <Bell className="h-4 w-4 animate-bounce" />
            </div>
            <div>
              <h3 className="text-xs sm:text-sm font-bold text-amber-950 dark:text-amber-200">
                Draf Balasan AI Menunggu Approval ({drafts.length})
              </h3>
              <p className="text-[11px] text-amber-800/90 dark:text-amber-400">
                Klik tombol &ldquo;Lihat &amp; Approve&rdquo; pada daftar di bawah untuk membuka detail draf chat sebelum dikirim.
              </p>
            </div>
          </div>
          <span className="self-start sm:self-auto text-[10px] font-bold px-2.5 py-1 rounded-full bg-amber-200 dark:bg-amber-900/80 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700 shrink-0">
            Perlu Approval Admin
          </span>
        </div>

        {/* List Ringkas Draf */}
        <div className="divide-y divide-amber-200/70 dark:divide-amber-900/50 bg-white/80 dark:bg-slate-900/80">
          {drafts.map((draft, index) => {
            const ticket = tickets.find((t) => t.id === draft.ticket_id);
            const isProcessing = processingTicketId === draft.ticket_id;

            return (
              <div
                key={draft.ticket_id}
                onClick={() => setSelectedTicketId(draft.ticket_id)}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-4 py-3 hover:bg-amber-50/90 dark:hover:bg-amber-950/30 transition cursor-pointer"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300">
                      #{index + 1}
                    </span>
                    <span className="text-xs sm:text-sm font-bold text-gray-900 dark:text-slate-100 truncate">
                      {draft.customer_name}
                    </span>
                    {ticket?.customer_id && (
                      <span className="text-[11px] font-mono text-gray-500 dark:text-slate-400">
                        {ticket.customer_id}
                      </span>
                    )}
                    {draft.runner_label && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold bg-amber-100/80 dark:bg-amber-900/50 text-amber-900 dark:text-amber-200 border border-amber-200 dark:border-amber-800/60">
                        🤖 {draft.runner_label}
                      </span>
                    )}
                    {draft.created_at && (
                      <span className="text-[10px] text-gray-400 dark:text-slate-500 flex items-center gap-1">
                        <Clock className="h-2.5 w-2.5" />
                        {formatTimeWITA(draft.created_at)}
                      </span>
                    )}
                  </div>

                  <p className="text-[11px] text-gray-600 dark:text-slate-400 line-clamp-1">
                    <MessageSquare className="h-3 w-3 inline mr-1 text-amber-600 dark:text-amber-400" />
                    <span className="italic">CS: &ldquo;{draft.incoming_text}&rdquo;</span>
                  </p>
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedTicketId(draft.ticket_id);
                  }}
                  disabled={isProcessing}
                  className="self-start sm:self-center shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-2xs transition cursor-pointer disabled:opacity-50"
                >
                  {isProcessing ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Memproses...</span>
                    </>
                  ) : (
                    <>
                      <Eye className="h-3.5 w-3.5" />
                      <span>Lihat &amp; Approve</span>
                    </>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Popup Detail Draf Chat + Approve */}
      <DraftApprovalModal
        draft={selectedDraft}
        ticket={selectedTicket}
        editedText={
          selectedDraft
            ? editedTexts[selectedDraft.ticket_id] ?? selectedDraft.reply_text ?? ''
            : ''
        }
        onTextChange={(txt) => {
          if (selectedDraft) onTextChange(selectedDraft.ticket_id, txt);
        }}
        onApprove={async () => {
          if (selectedDraft) await onApprove(selectedDraft.ticket_id);
        }}
        onReject={async () => {
          if (selectedDraft) await onReject(selectedDraft.ticket_id);
        }}
        onClose={() => setSelectedTicketId(null)}
        processing={Boolean(selectedDraft && processingTicketId === selectedDraft.ticket_id)}
      />
    </>
  );
}

interface TicketAiApprovalBannerProps {
  draft: PendingAiReplyDraft | null;
  ticket?: Ticket;
  editedText: string;
  onTextChange: (text: string) => void;
  onApprove: () => Promise<void> | void;
  onReject: () => Promise<void> | void;
  processing: boolean;
  hideTicketLink?: boolean;
}

/**
 * Varian untuk 1 tiket (mis. halaman detail tiket): tampil sebagai baris ringkas dengan tombol popup detail.
 */
export function TicketAiApprovalBanner({
  draft,
  ticket,
  editedText,
  onTextChange,
  onApprove,
  onReject,
  processing,
  hideTicketLink = false,
}: TicketAiApprovalBannerProps) {
  const [isModalOpen, setIsModalOpen] = useState(false);

  if (!draft) return null;

  return (
    <>
      <div
        onClick={() => setIsModalOpen(true)}
        className="p-3.5 sm:p-4 bg-gradient-to-r from-amber-50 to-orange-50 dark:from-amber-950/40 dark:to-orange-950/30 border-2 border-amber-300 dark:border-amber-800/80 rounded-2xl shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 cursor-pointer hover:border-amber-400 dark:hover:border-amber-700 transition"
      >
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <div className="p-2 rounded-xl bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300 shrink-0">
            <Bell className="h-4 w-4 animate-bounce" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-xs sm:text-sm font-bold text-amber-950 dark:text-amber-200">
                Draf Balasan AI Menunggu Approval
              </h3>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-200 dark:bg-amber-900/80 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
                Perlu Approval Admin
              </span>
              {draft.runner_label && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold bg-amber-200/70 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200">
                  🤖 {draft.runner_label}
                </span>
              )}
            </div>
            <p className="text-[11px] text-amber-800/90 dark:text-amber-400 line-clamp-1 mt-0.5">
              CS: &ldquo;{draft.incoming_text}&rdquo;
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setIsModalOpen(true);
          }}
          disabled={processing}
          className="self-start sm:self-center shrink-0 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
        >
          {processing ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Memproses...</span>
            </>
          ) : (
            <>
              <Eye className="h-3.5 w-3.5" />
              <span>Lihat Draf &amp; Approve</span>
            </>
          )}
        </button>
      </div>

      <DraftApprovalModal
        draft={isModalOpen ? draft : null}
        ticket={ticket}
        editedText={editedText}
        onTextChange={onTextChange}
        onApprove={onApprove}
        onReject={onReject}
        onClose={() => setIsModalOpen(false)}
        processing={processing}
        hideTicketLink={hideTicketLink}
      />
    </>
  );
}
