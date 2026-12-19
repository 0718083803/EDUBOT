// Approved 2026-12-19 by the project owner. Run: node build-template.js out.docx (needs the docx package).
// Builds the EduVest report-card template (DRAFT for approval), modelled on the paper mid-term report.
const fs = require('fs');
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, BorderStyle, AlignmentType,
  ImageRun, ShadingType, VerticalAlign, TableLayoutType, Footer,
} = require('docx');

const OUT = process.argv[2];
const LOGO = fs.readFileSync(__dirname + '/logo.png');
const W = 10466; // A4 width 11906 - 2 x 720 margins
const SERIF = 'Times New Roman';
const FILL = 'Arial';
const INK = '1F3A93'; // filled-in values, like the blue ink on the paper report
const NONE = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const NO_BORDERS = { top: NONE, bottom: NONE, left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE };
const CELL_NONE = { top: NONE, bottom: NONE, left: NONE, right: NONE };
const LINE = { style: BorderStyle.SINGLE, size: 6, color: '000000' };
const DOTS = { style: BorderStyle.DOTTED, size: 6, color: '555555' };

const label = (text, opts = {}) => new TextRun({ text, font: SERIF, bold: true, size: opts.size ?? 21, ...opts });
const value = (text, opts = {}) => new TextRun({ text, font: FILL, color: INK, size: opts.size ?? 21, ...opts });
const p = (children, opts = {}) => new Paragraph({ children, spacing: { before: 0, after: 0 }, ...opts });
const cell = (children, width, opts = {}) =>
  new TableCell({ children, width: { size: width, type: WidthType.DXA }, margins: { top: 50, bottom: 50, left: 90, right: 90 }, verticalAlign: VerticalAlign.CENTER, borders: opts.borders ?? CELL_NONE, ...opts });
const table = (widths, rows, borders) =>
  new Table({ width: { size: widths.reduce((a, b) => a + b, 0), type: WidthType.DXA }, columnWidths: widths, layout: TableLayoutType.FIXED, borders, rows });

/** "LABEL: value" with the value on an underline, like a form field. */
const field = (lbl, val, lw, vw) => [
  cell([p([label(lbl)])], lw),
  cell([p([value(val)])], vw, { borders: { top: NONE, left: NONE, right: NONE, bottom: DOTS } }),
];

// ── Header: logo left, school details right ──
const header = table([2000, W - 2000], [
  new TableRow({ children: [
    cell([p([new ImageRun({ type: 'png', data: LOGO, transformation: { width: 115, height: 87 } })])], 2000),
    cell([
      p([label('EDUVEST LEARNING INSTITUTION', { size: 32 })], { alignment: AlignmentType.RIGHT }),
      p([new TextRun({ text: 'A: Stand No. 7004/7542 Chikaka Street, Glen Norah A, Harare', font: SERIF, size: 18 })], { alignment: AlignmentType.RIGHT }),
      p([new TextRun({ text: 'C: +263 773 862 048', font: SERIF, size: 18 })], { alignment: AlignmentType.RIGHT }),
      p([new TextRun({ text: 'E: eduvestlearning@gmail.com', font: SERIF, size: 18 })], { alignment: AlignmentType.RIGHT }),
    ], W - 2000),
  ] }),
], NO_BORDERS);

const rule = new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: '000000', space: 1 } }, spacing: { before: 60, after: 120 }, children: [] });
const title = p([label('[MID-TERM / END OF TERM] ASSESSMENT REPORT', { size: 24, underline: {} })], { alignment: AlignmentType.CENTER, spacing: { before: 60, after: 160 } });

const nameRow = table([2300, W - 2300], [new TableRow({ children: field('NAME OF STUDENT:', '[Student full name]', 2300, W - 2300) })], NO_BORDERS);
const classRow = table([1100, 2500, 1000, 2300, 1000, W - 7900], [
  new TableRow({ children: [
    ...field('CLASS:', '[Class]', 1100, 2500),
    ...field('TERM:', '[Term]', 1000, 2300),
    ...field('YEAR:', '[Year]', 1000, W - 7900),
  ] }),
], NO_BORDERS);

// ── Marks table ──
const COLS = [2650, 1150, 1150, 900, W - 5850];
const BOX = { top: LINE, bottom: LINE, left: LINE, right: LINE };
const head = (t, w) => cell([p([label(t, { size: 19 })], { alignment: AlignmentType.CENTER })], w, { borders: BOX, shading: { type: ShadingType.CLEAR, fill: 'E8E8E8', color: 'auto' } });
const SUBJECTS = ['Combined Science', 'Physics', 'Chemistry', 'Biology', 'Computer Science', 'Heritage Studies', 'English Language', 'Mathematics', 'Shona Language'];
const markRow = (subject) => new TableRow({ height: { value: 400, rule: 'atLeast' }, children: [
  cell([p([label(subject.toUpperCase(), { size: 18 })])], COLS[0], { borders: BOX }),
  cell([p([value('[out of]', { size: 18 })], { alignment: AlignmentType.CENTER })], COLS[1], { borders: BOX }),
  cell([p([value('[mark]', { size: 18 })], { alignment: AlignmentType.CENTER })], COLS[2], { borders: BOX }),
  cell([p([value('[grade]', { size: 18 })], { alignment: AlignmentType.CENTER })], COLS[3], { borders: BOX }),
  cell([p([value("[subject teacher's comment]", { size: 18 })])], COLS[4], { borders: BOX }),
] });
const marks = table(COLS, [
  new TableRow({ tableHeader: true, children: [head('SUBJECT', COLS[0]), head('POSSIBLE MARK', COLS[1]), head('ACTUAL MARK', COLS[2]), head('GRADE', COLS[3]), head("TEACHER'S COMMENT/S", COLS[4])] }),
  ...SUBJECTS.map(markRow),
], { top: LINE, bottom: LINE, left: LINE, right: LINE, insideHorizontal: LINE, insideVertical: LINE });

const passed = table([3800, 1300, 1100, W - 6200], [
  new TableRow({ children: [...field('NUMBER OF SUBJECTS PASSED:', '[number]', 3800, 1300), ...field('OUT OF:', '[number]', 1100, W - 6200)] }),
], NO_BORDERS);

/** A comment block: bold heading, then the comment on dotted lines. */
const comment = (heading, placeholder, width = W) => [
  p([label(heading)], { spacing: { before: 200, after: 40 } }),
  table([width], [placeholder, ' '].map((t) => new TableRow({ height: { value: 380, rule: 'atLeast' }, children: [
    cell([p([value(t)])], width, { borders: { top: NONE, left: NONE, right: NONE, bottom: DOTS }, margins: { top: 40, bottom: 20, left: 0, right: 0 } }),
  ] })), NO_BORDERS),
];

const principal = table([W - 2700, 2700], [
  new TableRow({ children: [
    cell(comment("PRINCIPAL'S COMMENT", "[Principal's comment]", W - 2900), W - 2700, { verticalAlign: VerticalAlign.TOP, margins: { left: 0, right: 200, top: 0, bottom: 0 } }),
    cell([
      p([new TextRun({ text: 'SCHOOL STAMP', font: SERIF, size: 16, color: '777777' })], { alignment: AlignmentType.CENTER }),
      p([new TextRun({ text: ' ', size: 16 })]),
      p([label('PRINCIPAL', { size: 18 })], { alignment: AlignmentType.CENTER }),
      p([value('[date]', { size: 18 })], { alignment: AlignmentType.CENTER }),
    ], 2700, { borders: { top: LINE, bottom: LINE, left: LINE, right: LINE }, margins: { top: 120, bottom: 120, left: 90, right: 90 } }),
  ] }),
], NO_BORDERS);

const signatures = table([3700, 2100, 1550, 1500, 1000, W - 9850], [
  new TableRow({ children: [
    ...field("PARENT/GUARDIAN'S SIGNATURE:", '', 3700, 2100),
    ...field('ID NUMBER:', '', 1550, 1500),
    ...field('DATE:', '', 1000, W - 9850),
  ] }),
], NO_BORDERS);

const issued = p([label('ISSUED WITHOUT ALTERATION OR ERASURE', { italics: true, size: 20 })], { alignment: AlignmentType.CENTER, spacing: { before: 260, after: 60 } });
const sentNote = p([new TextRun({ text: 'Sent through EDUBOT, the school\u2019s WhatsApp service, on [date sent]. Marks as released by the school.', font: FILL, size: 15, color: '666666', italics: true })], { alignment: AlignmentType.CENTER });

const motto = new Footer({ children: [
  p([new TextRun({ text: '\u2018In education we invest and in God we trust\u2019', font: SERIF, italics: true, size: 18 })], {
    alignment: AlignmentType.CENTER,
    border: { top: { style: BorderStyle.THICK, size: 18, color: '404040', space: 4 } },
  }),
] });

const doc = new Document({
  creator: 'EDUBOT', title: 'EduVest assessment report (template)',
  sections: [{
    properties: {
      page: {
        size: { width: 11906, height: 16838 },
        margin: { top: 720, right: 720, bottom: 720, left: 720, footer: 360 },
        borders: {
          pageBorderTop: { style: BorderStyle.DOUBLE, size: 6, color: '000000', space: 18 },
          pageBorderBottom: { style: BorderStyle.DOUBLE, size: 6, color: '000000', space: 18 },
          pageBorderLeft: { style: BorderStyle.DOUBLE, size: 6, color: '000000', space: 18 },
          pageBorderRight: { style: BorderStyle.DOUBLE, size: 6, color: '000000', space: 18 },
        },
      },
    },
    footers: { default: motto },
    children: [
      header, rule, title, nameRow, p([], { spacing: { after: 60 } }), classRow, p([], { spacing: { after: 140 } }),
      marks, p([], { spacing: { after: 140 } }), passed,
      ...comment("CLASS TEACHER'S COMMENT", "[Class teacher's comment]"),
      principal, p([], { spacing: { after: 160 } }), signatures, issued, sentNote,
    ],
  }],
});

Packer.toBuffer(doc).then((buf) => { fs.writeFileSync(OUT, buf); console.log('written', OUT); });
