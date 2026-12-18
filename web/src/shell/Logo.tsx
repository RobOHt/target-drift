/** The app mark: a target whose center has drifted off the rings. */
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg className="brandmark__logo" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect width="24" height="24" rx="6" fill="#1f63c6" />
      <circle cx="11" cy="12.5" r="6.25" fill="none" stroke="#ffffff" strokeOpacity="0.55" strokeWidth="1.6" />
      <circle cx="11" cy="12.5" r="2.9" fill="none" stroke="#ffffff" strokeOpacity="0.8" strokeWidth="1.6" />
      <circle cx="15.6" cy="8.4" r="2" fill="#ffffff" />
    </svg>
  );
}
