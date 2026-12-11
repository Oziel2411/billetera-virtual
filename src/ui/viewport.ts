/**
 * Cierra el teclado y vuelve arriba. En iOS (modo standalone) el zoom o el desplazamiento
 * que provoca enfocar un campo queda pegado al cambiar de pantalla sin cerrar el teclado.
 */
export function resetViewport(): void {
  const active = document.activeElement;
  if (active instanceof HTMLElement) active.blur();
  window.scrollTo(0, 0);
}
