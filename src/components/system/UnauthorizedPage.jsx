import { useEffect, useRef } from 'react';
import { LockIcon } from '../icons/PosIcons.jsx';
import LineIcon from '../icons/LineIcons.jsx';
import '../../styles/error-screen.css';

/**
 * Displayed when a non-admin or unauthorized user reaches a locked admin page
 * or an unknown/restricted route.
 */
export default function UnauthorizedPage({ onGoHome }) {
  const homeBtnRef = useRef(null);

  useEffect(() => {
    homeBtnRef.current?.focus();
  }, []);

  return (
    <section
      className="err-screen err-screen--embedded unauth-screen"
      dir="rtl"
      role="alert"
      aria-live="polite"
      aria-labelledby="unauth-title"
    >
      <div className="err-card unauth-card">
        <span className="err-icon unauth-icon" aria-hidden="true">
          <LockIcon size={32} />
        </span>

        <div className="unauth-code" dir="ltr" aria-label="404">
          404
        </div>

        <h1 id="unauth-title" className="err-title">
          هذه الصفحه غير مصرح الوصول لك عليها
        </h1>

        <p className="err-lead">
          هذا القسم مقفل ومخصص لصلاحيات الإدارة فقط. يمكنك الرجوع إلى الصفحة الرئيسية للمتابعة.
        </p>

        <div className="err-actions">
          <button
            ref={homeBtnRef}
            type="button"
            className="err-btn err-btn--primary unauth-home-btn"
            onClick={onGoHome}
          >
            <LineIcon name="arrowRight" size={18} className="unauth-back-arrow" />
            <span>الرجوع إلى الصفحة الرئيسية</span>
          </button>
        </div>
      </div>
    </section>
  );
}
