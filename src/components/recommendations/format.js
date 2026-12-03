export const money = (n) => Number(n || 0).toLocaleString('ar-EG', { maximumFractionDigits: 2 });
export const count = (n) => Number(n || 0).toLocaleString('ar-EG');
export const variantName = (r) => [r.productName, r.size, r.color].filter(Boolean).join(' - ');

export const SEVERITY_LABEL = { critical: 'عاجل', warning: 'مهم', info: 'فرصة' };
export const ANOMALY_SEVERITY = { danger: 'خطير', warning: 'تحذير', info: 'معلومة' };
export const URGENCY = { critical: 'عاجل', warning: 'قريبًا', moderate: 'متوسط', safe: 'آمن' };
