export interface PdfInvoiceInput {
  invoiceNumber: string;
  status: string;
  issuedDate: string;
  dueDate: string;
  displayName: string;
  legalNote: string;
  regDetails?: string;
  customerName: string;
  customerBillingAddress?: string;
  customerEmail?: string;
  contractRef?: string;
  milestoneRef?: string;
  currency: string;
  lineItems: Array<{ description: string; quantity: number; unitAmountMinor: number; totalMinor: number }>;
  subtotalMinor: number;
  taxMinor: number;
  taxBasisPoints: number;
  totalMinor: number;
  paidMinor: number;
  balanceMinor: number;
  paymentProvider: string;
  paymentInstructions: string;
  paymentUrl?: string;
  terms?: string;
}

function pdfEscape(text: string): string {
  return text
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function fmtAmount(minor: number, currency: string): string {
  return `${currency} ${(minor / 100).toFixed(2)}`;
}

/**
 * Generates a real, standalone, valid PDF 1.4 invoice buffer with zero external dependencies.
 * Never embeds card inputs; displays legal suffix only when verified by caller.
 */
export function generateInvoicePdf(input: PdfInvoiceInput): Buffer {
  const lines: Array<{ text: string; size: number; bold?: boolean; y: number }> = [];
  let y = 760;
  const push = (text: string, size = 10, bold = false, gap = 16) => {
    lines.push({ text, size, bold, y });
    y -= gap;
  };

  push(input.displayName, 20, true, 22);
  push(input.legalNote, 9, false, 13);
  if (input.regDetails) push(input.regDetails, 9, false, 14);
  y -= 8;
  push(`INVOICE  ${input.invoiceNumber}   [${input.status.toUpperCase()}]`, 14, true, 20);
  push(`Issued: ${input.issuedDate}    Due: ${input.dueDate}`, 10, false, 16);
  if (input.contractRef || input.milestoneRef) {
    push(`Contract: ${input.contractRef ?? '-'}    Milestone: ${input.milestoneRef ?? '-'}`, 9, false, 16);
  }
  y -= 6;
  push('BILL TO', 9, true, 13);
  push(input.customerName, 11, true, 15);
  if (input.customerBillingAddress) push(input.customerBillingAddress, 9, false, 13);
  if (input.customerEmail) push(input.customerEmail, 9, false, 14);
  y -= 10;

  push('DESCRIPTION                                      QTY    UNIT AMOUNT       TOTAL', 9, true, 15);
  push('--------------------------------------------------------------------------------', 9, false, 12);
  for (const item of input.lineItems) {
    const desc = item.description.slice(0, 44).padEnd(48, ' ');
    const qty = String(item.quantity).padStart(3, ' ');
    const unit = fmtAmount(item.unitAmountMinor, input.currency).padStart(14, ' ');
    const total = fmtAmount(item.totalMinor, input.currency).padStart(13, ' ');
    push(`${desc}${qty} ${unit} ${total}`, 9, false, 14);
  }
  push('--------------------------------------------------------------------------------', 9, false, 14);
  push(`Subtotal: ${fmtAmount(input.subtotalMinor, input.currency)}`, 10, false, 15);
  if (input.taxMinor > 0 || input.taxBasisPoints > 0) {
    push(`Tax (${(input.taxBasisPoints / 100).toFixed(2)}%): ${fmtAmount(input.taxMinor, input.currency)}`, 10, false, 15);
  }
  push(`Total: ${fmtAmount(input.totalMinor, input.currency)}`, 12, true, 17);
  push(`Paid: ${fmtAmount(input.paidMinor, input.currency)}    Balance due: ${fmtAmount(input.balanceMinor, input.currency)}`, 10, true, 22);

  push(`PAYMENT INSTRUCTIONS (${input.paymentProvider})`, 9, true, 14);
  for (const part of input.paymentInstructions.match(/.{1,82}/g) ?? [input.paymentInstructions]) {
    push(part, 9, false, 13);
  }
  if (input.paymentUrl) {
    push(`Approved payment link: ${input.paymentUrl}`, 9, false, 14);
  }
  if (input.terms) {
    y -= 6;
    push('TERMS', 9, true, 13);
    for (const part of input.terms.match(/.{1,82}/g) ?? [input.terms]) {
      push(part, 9, false, 13);
    }
  }

  const streamOps = lines
    .map((l) => {
      const font = l.bold ? '/F2' : '/F1';
      return `BT ${font} ${l.size} Tf 48 ${Math.max(40, l.y)} Td (${pdfEscape(l.text)}) Tj ET`;
    })
    .join('\n');
  const streamBuf = Buffer.from(streamOps, 'utf8');

  const objects: string[] = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >> endobj',
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj',
    `6 0 obj << /Length ${streamBuf.length} >> stream\n${streamOps}\nendstream endobj`
  ];

  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, 'utf8'));
    out += `${obj}\n`;
  }
  const xrefPos = Buffer.byteLength(out, 'utf8');
  out += `xref\n0 ${objects.length + 1}\n`;
  out += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(out, 'utf8');
}
