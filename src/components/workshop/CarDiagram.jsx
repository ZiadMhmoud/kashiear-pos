import INTAKE from '../../../shared/vehicleIntake.json';

const SHAPES = { scratch: 'round', dent: 'square', break: 'diamond' };

/** Top view of the car. Tap it to drop a marker; markers are numbered and the selected one is ringed. */
export default function CarDiagram({ damages, selected, onAdd, onSelect, readOnly = false }) {
  function tap(e) {
    if (readOnly || !onAdd) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * 100;
    const y = ((e.clientY - r.top) / r.height) * 100;
    if (x < 8 || x > 92 || y < 1 || y > 99) return; // taps on the empty margin are not on the car
    onAdd(Math.round(x * 10) / 10, Math.round(y * 10) / 10);
  }
  return (
    <div className="cd">
      <span className="cd-end is-top">الأمام</span>
      <div className={`cd-stage${readOnly ? '' : ' is-live'}`} onClick={tap} role={readOnly ? 'img' : 'application'} aria-label="رسم السيارة من أعلى. اضغط لإضافة ملاحظة">
        <svg viewBox={INTAKE.diagram.viewBox} aria-hidden="true">
          <path className="cd-body" d="M32 16C40 6 60 6 68 16L72 42L73 150L69 184C60 194 40 194 31 184L27 150L28 42Z" />
          <path className="cd-glass" d="M36 62H64L68 80H32Z" />
          <rect className="cd-roof" x="37" y="84" width="26" height="46" rx="7" />
          <path className="cd-glass" d="M33 136H67L63 154H37Z" />
          <rect className="cd-wheel" x="17" y="44" width="8" height="22" rx="3" />
          <rect className="cd-wheel" x="75" y="44" width="8" height="22" rx="3" />
          <rect className="cd-wheel" x="17" y="138" width="8" height="22" rx="3" />
          <rect className="cd-wheel" x="75" y="138" width="8" height="22" rx="3" />
          <ellipse className="cd-light" cx="39" cy="15" rx="6" ry="3" />
          <ellipse className="cd-light" cx="61" cy="15" rx="6" ry="3" />
          <rect className="cd-light" x="35" y="181" width="9" height="4" rx="2" />
          <rect className="cd-light" x="56" y="181" width="9" height="4" rx="2" />
          <ellipse className="cd-light" cx="23" cy="72" rx="4" ry="3" />
          <ellipse className="cd-light" cx="77" cy="72" rx="4" ry="3" />
          <path className="cd-line" d="M34 36Q50 30 66 36" />
          <path className="cd-line" d="M34 168Q50 174 66 168" />
        </svg>
        {damages.map((d, i) => (
          <button key={i} type="button" className={`cd-mk is-${SHAPES[d.type]}${selected === i ? ' is-sel' : ''}`} style={{ left: `${d.x}%`, top: `${d.y}%` }}
            onClick={(e) => { e.stopPropagation(); onSelect?.(i); }} aria-label={`ملاحظة ${i + 1}: ${INTAKE.damageTypes[d.type]} ${d.zone}`}><b>{i + 1}</b></button>
        ))}
      </div>
      <span className="cd-end is-bottom">الخلف</span>
    </div>
  );
}
