// عرض نص قانوني مقسّم بنود (سياسة الخصوصية، عقد الاستخدام). النصوص نفسها في
// shared/*.json، والقيم بين {{ }} بتتملى من بيانات المحل أو المورّد.

export function fillPlaceholders(text, values, transform = (value) => value) {
  return String(text).replace(/\{\{(\w+)\}\}/g, (match, key) => (
    Object.prototype.hasOwnProperty.call(values, key) ? transform(values[key]) : match
  ));
}

export const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

/**
 * HTML صفحة مستقلة للطباعة (نافذة الطباعة مالهاش ستايلات التطبيق).
 * القيم والعنوان بيتعملهم escape (بيانات المحل ممكن تحتوي HTML)؛ `footer` ماركاب موثوق من الكود.
 */
export function legalDocumentHtml({ title, subtitle, sections, values, footer = '' }) {
  const body = sections
    .map((section) => `<h2>${section.heading}</h2>${section.body
      .map((line) => `<p>${fillPlaceholders(line, values, escapeHtml)}</p>`).join('')}`)
    .join('');
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
    <title>${escapeHtml(title)}</title>
    <style>body{font-family:'Segoe UI',Tahoma,sans-serif;line-height:1.9;padding:32px;max-width:760px;margin:auto}
    h1{font-size:22px}h2{font-size:16px;margin-top:22px}p{margin:6px 0}
    .box{border:1px solid #888;padding:12px;margin-top:24px}</style></head>
    <body><h1>${escapeHtml(title)}</h1><p><small>${escapeHtml(subtitle)}</small></p>${body}${footer}</body></html>`;
}

// iframe مخفي بدل window.open: main.js بيرفض كل نوافذ window.open، فالطباعة القديمة كانت بتفشل.
export function printLegalDocument(document_) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden';
  const cleanup = () => frame.remove();
  frame.onload = () => {
    frame.contentWindow.onafterprint = cleanup;
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(cleanup, 60000); // shortcut: لو afterprint ما اتطلقش، نشيل الإطار بعد دقيقة
  };
  frame.srcdoc = legalDocumentHtml(document_);
  document.body.appendChild(frame);
}

export default function LegalDocumentText({ sections, values, style }) {
  return (
    <div style={{ fontSize: '13px', lineHeight: 1.9, color: '#334155', ...style }}>
      {sections.map((section) => (
        <section key={section.heading} style={{ marginBottom: '14px' }}>
          <h4 style={{ fontSize: '14px', fontWeight: 800, color: '#1E293B', margin: '0 0 4px 0' }}>
            {section.heading}
          </h4>
          {section.body.map((line) => (
            <p key={line} style={{ margin: '4px 0' }}>{fillPlaceholders(line, values)}</p>
          ))}
        </section>
      ))}
    </div>
  );
}
