export interface ParsedBillingBlock {
  billing_status: string;
  billing_month: string;
  invoice_number: string;
  payment_amount: string;
  last_payment_date: string;
  last_payment_time: string;
  usage_period: string;
  payment_channel: string;
}

const BILLING_LABELS: Array<{ key: keyof ParsedBillingBlock; aliases: RegExp }> = [
  { key: 'billing_status', aliases: /^(?:status(?:\s*pembayaran|\s*tagihan)?)$/i },
  { key: 'billing_month', aliases: /^(?:tahun\s*bulan|bulan\s*tagihan|bln\s*tagihan)$/i },
  { key: 'invoice_number', aliases: /^(?:no\.?\s*invoice|nomor\s*invoice|invoice)$/i },
  { key: 'payment_amount', aliases: /^(?:rp\.?\s*total|total\s*tagihan|nominal(?:\s*bayar)?|jumlah\s*bayar)$/i },
  {
    key: 'last_payment_date',
    aliases: /^(?:tgl\.?\s*lunas|tanggal\s*lunas|tanggal\s*bayar(?:\s*terakhir)?|tgl\.?\s*bayar)$/i,
  },
  { key: 'usage_period', aliases: /^(?:periode\s*penggunaan|periode\s*pemakaian|periode)$/i },
  { key: 'payment_channel', aliases: /^(?:metode(?:\s*bayar)?|channel(?:\s*bayar)?|via|bank)$/i },
];

function isLabelLine(line: string): keyof ParsedBillingBlock | null {
  const cleaned = line.replace(/[:=\-]+$/, '').trim();
  for (const item of BILLING_LABELS) {
    if (item.aliases.test(cleaned)) {
      return item.key;
    }
  }
  return null;
}

function normalizeDateAndTime(raw: string): { date: string; time: string } {
  const isoMatch = raw.match(/(\d{4})-(\d{2})-(\d{2})(?:[\sT]+(\d{2}:\d{2}))?/);
  if (isoMatch) {
    return {
      date: `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`,
      time: isoMatch[4] || '',
    };
  }

  const dmyMatch = raw.match(/(\d{2})[\/\-](\d{2})[\/\-](\d{4})(?:[\sT]+(\d{2}:\d{2}))?/);
  if (dmyMatch) {
    return {
      date: `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`,
      time: dmyMatch[4] || '',
    };
  }

  return { date: '', time: '' };
}

export function parseBillingBlock(rawText: string): ParsedBillingBlock {
  const result: ParsedBillingBlock = {
    billing_status: '',
    billing_month: '',
    invoice_number: '',
    payment_amount: '',
    last_payment_date: '',
    last_payment_time: '',
    usage_period: '',
    payment_channel: '',
  };

  if (!rawText || !rawText.trim()) return result;

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    // 1. Cek format sebaris: "Label: Nilai" atau "Label<TAB>Nilai"
    const inlineMatch = line.match(/^([^:\t=]+?)\s*(?::|=|\t)\s*(.+)$/);
    if (inlineMatch) {
      const labelKey = isLabelLine(inlineMatch[1]);
      if (labelKey) {
        const val = inlineMatch[2].trim();
        if (labelKey === 'last_payment_date') {
          const dt = normalizeDateAndTime(val);
          if (dt.date) result.last_payment_date = dt.date;
          if (dt.time) result.last_payment_time = dt.time;
        } else {
          result[labelKey] = val;
        }
        continue;
      }
    }

    // 2. Cek format 2 baris: Baris i = Label, Baris i+1 = Nilai
    const key = isLabelLine(line);
    if (key && i + 1 < lines.length) {
      const nextLine = lines[i + 1];
      if (!isLabelLine(nextLine)) {
        if (key === 'last_payment_date') {
          const dt = normalizeDateAndTime(nextLine);
          if (dt.date) result.last_payment_date = dt.date;
          if (dt.time) result.last_payment_time = dt.time;
        } else {
          result[key] = nextLine;
        }
        i += 1;
      }
    }
  }

  return result;
}
