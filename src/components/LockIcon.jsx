const ICONS = {
  lock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></>,
  check: <path d="M5 13l4 4L19 7" />,
  doc: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></>,
  shield: <><path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z" /><path d="M9 12l2 2 4-4" /></>,
  monitor: <><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></>,
  download: <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />,
  chart: <path d="M4 20V10M10 20V4M16 20v-8M22 20H2" />,
  sheet: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M9 8l6 8M15 8l-6 8" /></>,
  fox: <><path d="M4 4l5 3h6l5-3v8a8 8 0 0 1-16 0z" /><circle cx="9.5" cy="12" r="1" /><circle cx="14.5" cy="12" r="1" /></>,
};

// أيقونات خطية ثابتة؛ بدون HTML خام (ممنوع في المشروع).
export default function Icon({ name }) {
  return (
    <svg
      className="lk-icon"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[name]}
    </svg>
  );
}
