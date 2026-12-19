import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';

/**
 * Draws the PDF report card (approved layout, docs/report-card/) and payment receipt IN MEMORY.
 * Nothing is ever written to disk. Pure: callers pass the data after the access check.
 */

export interface ReportSubject {
  subject: string;
  percentage: number;
  mark: number | null;
  outOf: number | null;
  grade: string | null;
  remark: string | null;
}

export interface ReportCardData {
  fullName: string;
  className: string;
  termLabel: string; // "Term 1 2026"
  termSort: string; // "2026-1"
  title: string | null; // from the school's report rules; null → "ASSESSMENT REPORT"
  subjects: ReportSubject[];
  subjectsPassed: number | null;
  subjectsTotal: number | null;
  classTeacherRemark: string | null;
  principalRemark: string | null;
  sentOn: Date;
}

export interface ReceiptItem {
  periodLabel: string;
  feeCategory: string;
  amountMinor: number;
}

export interface ReceiptData {
  receiptNumber: string;
  issuedAt: string; // ISO time
  fullName: string;
  className: string;
  periodLabel: string;
  currency: string;
  amountMinor: number;
  balanceAfterMinor: number;
  paymentMethod: string;
  paymentReference: string | null;
  items: ReceiptItem[];
  sentOn: Date;
}

const SCHOOL = {
  name: 'EDUVEST LEARNING INSTITUTION',
  address: 'A: Stand No. 7004/7542 Chikaka Street, Glen Norah A, Harare',
  phone: 'C: +263 773 862 048',
  email: 'E: eduvestlearning@gmail.com',
  motto: '\u2018In education we invest and in God we trust\u2019',
};
const INK = '#1F3A93'; // filled-in values, like the blue ink on the paper report
const PAGE = { width: 595.28, height: 841.89 }; // A4
const M = 36; // margin
const W = PAGE.width - 2 * M;
const FOOT_Y = PAGE.height - M - 20;

let logo: Buffer | null | undefined;
function schoolLogo(): Buffer | null {
  if (logo === undefined) {
    try {
      logo = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'assets', 'logo.png'));
    } catch {
      logo = null; // the PDF is still drawn, without the logo
    }
  }
  return logo;
}

/** The standard PDF fonts only cover Windows-1252: anything else becomes '?', never broken output. */
export function pdfText(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/[^\u0020-\u007E\u00A0-\u00FF\u2018\u2019\u201C\u201D\u2013\u2014\u2022\u20AC]/g, '?');
}

const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
export const money = (minor: number, currency: string) =>
  `${currency === 'USD' ? '$' : `${currency} `}${(minor / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
const day = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Harare' });
const METHODS: Record<string, string> = { cash: 'Cash', bank_transfer: 'Bank transfer', card: 'Card', mobile_money: 'Mobile money', other: 'Other' };

type Doc = PDFKit.PDFDocument;

function toBuffer(doc: Doc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

function newDoc(title: string): Doc {
  return new PDFDocument({
    size: 'A4',
    margin: M,
    compress: true,
    autoFirstPage: false,
    info: { Title: title, Author: 'EduVest Learning Institution', Producer: 'EDUBOT', Creator: 'EDUBOT' },
  });
}

/** Page frame: double border and the motto footer, like the paper report. */
function addPage(doc: Doc): void {
  doc.addPage();
  doc.save().lineWidth(0.6).strokeColor('#000');
  doc.rect(M - 14, M - 14, W + 28, PAGE.height - 2 * M + 28).stroke();
  doc.rect(M - 11, M - 11, W + 22, PAGE.height - 2 * M + 22).stroke();
  doc.lineWidth(2.2).strokeColor('#404040').moveTo(M, FOOT_Y - 4).lineTo(M + W, FOOT_Y - 4).stroke();
  doc.restore();
  doc.font('Times-Italic').fontSize(9).fillColor('#000').text(SCHOOL.motto, M, FOOT_Y, { width: W, align: 'center', lineBreak: false });
}

function header(doc: Doc): number {
  const img = schoolLogo();
  if (img) doc.image(img, M + 2, M + 2, { fit: [86, 65] });
  let y = M + 6;
  doc.fillColor('#000').font('Times-Bold').fontSize(16).text(SCHOOL.name, M, y, { width: W, align: 'right' });
  y += 22;
  doc.font('Times-Roman').fontSize(9);
  for (const line of [SCHOOL.address, SCHOOL.phone, SCHOOL.email]) {
    doc.text(line, M, y, { width: W, align: 'right' });
    y += 12;
  }
  y = Math.max(y, M + 70) + 4;
  doc.lineWidth(1.2).strokeColor('#000').moveTo(M, y).lineTo(M + W, y).stroke();
  return y + 10;
}

/** "LABEL: value" with the value on a dotted line. Returns the x after the field. */
function field(doc: Doc, label: string, value: string, x: number, y: number, labelWidth: number, valueWidth: number): void {
  doc.fillColor('#000').font('Times-Bold').fontSize(10.5).text(label, x, y, { width: labelWidth, lineBreak: false });
  doc.fillColor(INK).font('Helvetica').fontSize(10.5).text(pdfText(value), x + labelWidth, y, { width: valueWidth - 4, lineBreak: false, ellipsis: true });
  doc.save().lineWidth(0.6).strokeColor('#555').dash(1, { space: 1.5 });
  doc.moveTo(x + labelWidth, y + 12).lineTo(x + labelWidth + valueWidth - 4, y + 12).stroke();
  doc.undash().restore();
}

/** Text on dotted lines (at least `lines` of them). Returns the y below. */
function dottedText(doc: Doc, text: string, x: number, y: number, width: number, lines: number): number {
  doc.font('Helvetica').fontSize(10.5);
  const lineH = 19;
  const textLines = text ? Math.round(doc.heightOfString(pdfText(text), { width }) / doc.currentLineHeight(true)) : 0;
  const count = Math.max(lines, textLines);
  if (text) doc.fillColor(INK).text(pdfText(text), x, y + 4, { width, lineGap: lineH - doc.currentLineHeight() });
  doc.save().lineWidth(0.6).strokeColor('#555').dash(1, { space: 1.5 });
  for (let i = 1; i <= count; i++) doc.moveTo(x, y + i * lineH).lineTo(x + width, y + i * lineH).stroke();
  doc.undash().restore();
  return y + count * lineH;
}

function splitTerm(label: string, sort: string): { term: string; year: string } {
  const year = /^(\d{4})-/.exec(sort)?.[1] ?? '';
  const term = year ? label.replace(year, '').replace(/\s+/g, ' ').trim() : label;
  return { term: term || label, year };
}

export async function reportCardPdf(d: ReportCardData): Promise<Buffer> {
  const doc = newDoc('EduVest assessment report');
  addPage(doc);
  let y = header(doc);

  const title = pdfText((d.title ?? 'ASSESSMENT REPORT').toUpperCase());
  doc.fillColor('#000').font('Times-Bold').fontSize(12).text(title, M, y, { width: W, align: 'center', underline: true });
  y += 26;

  field(doc, 'NAME OF STUDENT:', d.fullName, M, y, 115, W - 115);
  y += 24;
  const { term, year } = splitTerm(d.termLabel, d.termSort);
  field(doc, 'CLASS:', d.className, M, y, 55, 125);
  field(doc, 'TERM:', term, M + 180, y, 50, 115);
  field(doc, 'YEAR:', year, M + 345, y, 50, W - 345 - 50);
  y += 30;

  // Marks table (columns as the approved template)
  const cols = [132.5, 57.5, 57.5, 45, W - 292.5];
  const xs = cols.reduce<number[]>((acc, w, i) => [...acc, (acc[i] ?? M) + w], [M]);
  const heads = ['SUBJECT', 'POSSIBLE MARK', 'ACTUAL MARK', 'GRADE', "TEACHER'S COMMENT/S"];
  const small = d.subjects.length > 14;
  const fs = small ? 8 : 9;
  const drawHead = () => {
    const h = 26;
    doc.save().rect(M, y, W, h).fill('#E8E8E8').restore();
    doc.fillColor('#000').font('Times-Bold').fontSize(9);
    heads.forEach((t, i) => doc.text(t, xs[i]! + 3, y + (doc.heightOfString(t, { width: cols[i]! - 6 }) > 12 ? 3 : 8), { width: cols[i]! - 6, align: 'center' }));
    grid(h);
    y += h;
  };
  const grid = (h: number) => {
    doc.save().lineWidth(0.6).strokeColor('#000').rect(M, y, W, h).stroke();
    for (const x of xs.slice(1, -1)) doc.moveTo(x, y).lineTo(x, y + h).stroke();
    doc.restore();
  };
  drawHead();
  for (const s of d.subjects) {
    const remark = s.remark ? pdfText(s.remark) : '';
    doc.font('Helvetica').fontSize(fs);
    const h = Math.max(small ? 15 : 20, doc.heightOfString(remark || ' ', { width: cols[4]! - 6 }) + 8);
    if (y + h > FOOT_Y - 30) {
      addPage(doc);
      y = M + 10;
      drawHead();
    }
    const mid = y + h / 2 - fs / 2 - 1;
    doc.fillColor('#000').font('Times-Bold').fontSize(fs).text(pdfText(s.subject.toUpperCase()), xs[0]! + 4, mid, { width: cols[0]! - 8, lineBreak: false, ellipsis: true });
    doc.fillColor(INK).font('Helvetica').fontSize(fs);
    const possible = s.outOf === null ? '' : num(s.outOf);
    const actual = s.mark === null ? `${num(s.percentage)}%` : num(s.mark);
    doc.text(possible, xs[1]!, mid, { width: cols[1]!, align: 'center', lineBreak: false });
    doc.text(actual, xs[2]!, mid, { width: cols[2]!, align: 'center', lineBreak: false });
    doc.text(s.grade ? pdfText(s.grade) : '', xs[3]!, mid, { width: cols[3]!, align: 'center', lineBreak: false });
    doc.text(remark, xs[4]! + 3, y + 4, { width: cols[4]! - 6 });
    grid(h);
    y += h;
  }
  y += 14;

  const needed = 300;
  if (y + needed > FOOT_Y) {
    addPage(doc);
    y = M + 10;
  }
  field(doc, 'NUMBER OF SUBJECTS PASSED:', d.subjectsPassed === null ? '' : String(d.subjectsPassed), M, y, 185, 65);
  field(doc, 'OUT OF:', d.subjectsTotal === null ? '' : String(d.subjectsTotal), M + 250, y, 55, W - 305);
  y += 26;

  doc.fillColor('#000').font('Times-Bold').fontSize(10.5).text("CLASS TEACHER'S COMMENT", M, y);
  y = dottedText(doc, d.classTeacherRemark ?? '', M, y + 12, W, 2) + 14;

  // Principal's comment beside the stamp box. The box stays EMPTY on the WhatsApp copy.
  const boxW = 135;
  const leftW = W - boxW - 12;
  doc.fillColor('#000').font('Times-Bold').fontSize(10.5).text("PRINCIPAL'S COMMENT", M, y);
  const afterComment = dottedText(doc, d.principalRemark ?? '', M, y + 12, leftW, 2);
  const boxY = y;
  doc.save().lineWidth(0.8).strokeColor('#000').rect(M + W - boxW, boxY, boxW, 78).stroke().restore();
  doc.fillColor('#777').font('Times-Roman').fontSize(8).text('SCHOOL STAMP', M + W - boxW, boxY + 6, { width: boxW, align: 'center' });
  doc.fillColor('#000').font('Times-Bold').fontSize(9).text('PRINCIPAL', M + W - boxW, boxY + 62, { width: boxW, align: 'center' });
  doc.fillColor('#666').font('Helvetica-Oblique').fontSize(7.5).text(`Sent through EDUBOT on ${day(d.sentOn)}`, M + W - boxW, boxY + 82, { width: boxW, align: 'center' });
  y = Math.max(afterComment, boxY + 96) + 14;

  field(doc, "PARENT/GUARDIAN'S SIGNATURE:", '', M, y, 180, 100);
  field(doc, 'ID NUMBER:', '', M + 285, y, 70, 85);
  field(doc, 'DATE:', '', M + 440, y, 40, W - 480);
  y += 32;

  doc.fillColor('#000').font('Times-BoldItalic').fontSize(10).text('ISSUED WITHOUT ALTERATION OR ERASURE', M, y, { width: W, align: 'center' });
  y += 16;
  doc.fillColor('#666').font('Helvetica-Oblique').fontSize(7.5).text(
    `Sent through EDUBOT, the school\u2019s WhatsApp service, on ${day(d.sentOn)}. Marks as released by the school.`,
    M, y, { width: W, align: 'center' },
  );
  return toBuffer(doc);
}

export async function receiptPdf(d: ReceiptData): Promise<Buffer> {
  const doc = newDoc('EduVest payment receipt');
  addPage(doc);
  let y = header(doc);
  doc.fillColor('#173D8F').font('Helvetica-Bold').fontSize(14).text('OFFICIAL PAYMENT RECEIPT', M, y, { width: W, align: 'center' });
  y += 30;

  const row = (label: string, value: string) => {
    doc.fillColor('#000').font('Helvetica-Bold').fontSize(10).text(label, M, y, { width: 190, lineBreak: false });
    doc.fillColor('#142B55').font('Helvetica').fontSize(10).text(pdfText(value), M + 190, y, { width: W - 190 });
    y += 18;
  };
  const issued = new Date(d.issuedAt);
  row('Receipt:', d.receiptNumber);
  row('Date/time:', `${day(issued)}, ${issued.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Harare' })}`);
  row('Student:', d.fullName);
  row('Class:', d.className);
  row('Academic period:', d.periodLabel);
  y += 8;

  const cols = [200, 200, W - 400];
  const xs = [M, M + cols[0]!, M + cols[0]! + cols[1]!];
  const line = (cells: string[], bold: boolean, fill?: string) => {
    if (fill) doc.save().rect(M, y, W, 20).fill(fill).restore();
    doc.save().lineWidth(0.6).strokeColor('#000').rect(M, y, W, 20).stroke();
    for (const x of xs.slice(1)) doc.moveTo(x, y).lineTo(x, y + 20).stroke();
    doc.restore();
    doc.fillColor('#000').font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5);
    cells.forEach((c, i) => doc.text(pdfText(c), xs[i]! + 5, y + 6, { width: cols[i]! - 10, lineBreak: false, ellipsis: true, align: i === 2 ? 'right' : 'left' }));
    y += 20;
  };
  line(['Academic period', 'Fee category', 'Allocated'], true, '#E8E8E8');
  for (const it of d.items) line([it.periodLabel, it.feeCategory, money(it.amountMinor, d.currency)], false);
  y += 14;

  row('Amount received:', money(d.amountMinor, d.currency));
  row('Method:', METHODS[d.paymentMethod] ?? 'Other');
  row('Payment reference:', d.paymentReference ?? 'Not provided');
  row('Outstanding after payment:', money(d.balanceAfterMinor, d.currency));
  y += 10;
  doc.lineWidth(0.8).strokeColor('#000').moveTo(M, y).lineTo(M + W, y).stroke();
  y += 10;
  doc.fillColor('#000').font('Helvetica').fontSize(10).text('Thank you. Please retain this receipt for your records.', M, y, { width: W });
  y += 22;
  doc.fillColor('#666').font('Helvetica-Oblique').fontSize(7.5).text(
    `Copy of the receipt issued by the school office, sent through EDUBOT, the school\u2019s WhatsApp service, on ${day(d.sentOn)}.`,
    M, y, { width: W, align: 'center' },
  );
  return toBuffer(doc);
}
