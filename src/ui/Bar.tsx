/** Barra fina con SVG: el ancho va en un atributo, porque la CSP no permite estilos inline. */
export function Bar({ percent, className }: { readonly percent: number | null; readonly className?: string }) {
  const width = percent === null || !Number.isFinite(percent) ? 0 : Math.min(100, Math.max(0, percent));
  return (
    <svg
      className={className === undefined ? 'summary-bar' : `summary-bar ${className}`}
      viewBox="0 0 100 4"
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect className="summary-bar-track" x="0" y="0" width="100" height="4" rx="2" />
      <rect className="summary-bar-fill" x="0" y="0" width={width} height="4" rx="2" />
    </svg>
  );
}
