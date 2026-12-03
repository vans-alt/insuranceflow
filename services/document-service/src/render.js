'use strict';
/**
 * Render model → PDF bytes (pdfkit, built-in Helvetica — no font files needed).
 *
 * Layout contract relied on by the agent's PDF chunker (services/agent-service/rag/pdf.py):
 * every section starts with its own line "N. Heading", so extracted text splits cleanly into
 * citable sections — the same unit the knowledge markdown uses.
 */
const PDFDocument = require('pdfkit');

// Built-in PDF fonts only cover WinAnsi. Map the characters our content uses.
const CHAR_MAP = { '₹': 'Rs. ', '≥': '>=', '≤': '<=', '→': '->', '…': '...', '✔': '', '⚠': '' };
const sanitize = (s) => String(s ?? '').replace(/[₹≥≤→…✔⚠]/g, (c) => CHAR_MAP[c]).replace(/[^\x09\x0A\x0D\x20-\x7E -ÿ–—‘’“”•]/g, '');

const COLORS = { brand: '#0f766e', ink: '#111827', muted: '#6b7280', rule: '#d1d5db' };
const FOOTER = 'InsureFlow demo document - illustrative terms, not a real insurance contract.';

function renderPdf(model) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 56, bottom: 64, left: 56, right: 56 },
      bufferPages: true,
      info: { Title: sanitize(model.title), Author: 'InsureFlow', Subject: model.docType },
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;

    // Header
    doc.fillColor(COLORS.brand).font('Helvetica-Bold').fontSize(11).text('InsureFlow', { continued: false });
    doc.moveDown(0.4);
    doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(18).text(sanitize(model.title));
    if (model.subtitle) doc.fillColor(COLORS.muted).font('Helvetica').fontSize(10).text(sanitize(model.subtitle));
    doc.moveDown(0.6);
    doc.strokeColor(COLORS.rule).lineWidth(0.5).moveTo(doc.x, doc.y).lineTo(doc.x + width, doc.y).stroke();
    doc.moveDown(0.8);

    model.sections.forEach((section, i) => {
      if (doc.y > doc.page.height - 140) doc.addPage();
      doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(12.5).text(sanitize(`${i + 1}. ${section.heading}`));
      doc.moveDown(0.3);
      doc.font('Helvetica').fontSize(10).fillColor(COLORS.ink);

      for (const [label, value] of section.rows || []) {
        doc.font('Helvetica-Bold').text(`${sanitize(label)}: `, { continued: true }).font('Helvetica').text(sanitize(value));
      }
      // `blocks` keeps the source order (wordings); otherwise paragraphs, then bullets.
      const blocks = section.blocks
        || [...(section.paragraphs || []).map((text) => ({ type: 'p', text })), ...(section.bullets || []).map((text) => ({ type: 'li', text }))];
      for (const b of blocks) {
        if (b.type === 'li') doc.text(`• ${sanitize(b.text)}`, { indent: 10, lineGap: 1.5 });
        else doc.text(sanitize(b.text), { lineGap: 1.5, align: 'left' });
        doc.moveDown(0.25);
      }
      doc.moveDown(0.6);
    });

    // Watermark + footer on every page
    const range = doc.bufferedPageRange();
    for (let p = range.start; p < range.start + range.count; p++) {
      doc.switchToPage(p);
      if (model.watermark) {
        doc.save().rotate(-30, { origin: [doc.page.width / 2, doc.page.height / 2] })
          .fillColor('#dc2626').opacity(0.12).font('Helvetica-Bold').fontSize(80)
          .text(sanitize(model.watermark), 0, doc.page.height / 2 - 40, { width: doc.page.width, align: 'center', lineBreak: false })
          .restore();
        doc.opacity(1);
      }
      const bottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0; // allow writing into the margin without triggering a new page
      doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8)
        .text(`${FOOTER}  Page ${p + 1} of ${range.count}`, doc.page.margins.left, doc.page.height - 40, { width, align: 'center', lineBreak: false });
      doc.page.margins.bottom = bottom;
    }
    doc.end();
  });
}

module.exports = { renderPdf, sanitize };
