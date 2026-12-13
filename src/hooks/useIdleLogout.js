import { useEffect, useRef } from 'react';

const ACTIVITY_EVENTS = ['mousedown', 'keydown', 'wheel', 'touchstart'];

// Signs the user out after `minutes` with no input, so a case file is never left open on an unattended screen.
// minutes <= 0 or enabled=false turns it off.
export default function useIdleLogout(enabled, minutes, onIdle) {
  const onIdleRef = useRef(onIdle);
  useEffect(() => {
    onIdleRef.current = onIdle;
  }, [onIdle]);
  useEffect(() => {
    if (!enabled || !(minutes > 0)) return undefined;
    let timer;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => onIdleRef.current(), minutes * 60 * 1000);
    };
    arm();
    ACTIVITY_EVENTS.forEach((name) => window.addEventListener(name, arm, { passive: true }));
    return () => {
      clearTimeout(timer);
      ACTIVITY_EVENTS.forEach((name) => window.removeEventListener(name, arm));
    };
  }, [enabled, minutes]);
}
