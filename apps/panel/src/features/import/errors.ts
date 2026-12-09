import { ApiError } from '../../lib/api';

/** El servidor no devuelve el motivo de un `invalid_input`, solo los campos inválidos. */
export function importErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.code === 'forbidden') {
      return 'Solo el dueño o un admin puede importar propiedades.';
    }
    if (error.code === 'invalid_input') {
      if (error.issues && error.issues.length > 0) {
        const fields = [...new Set(error.issues.map((issue) => issue.path?.[0]).filter(Boolean))];
        return `Revisa estos datos del archivo: ${fields.join(', ')}.`;
      }
      if (error.reason) return `El servidor rechazó el archivo (${error.reason}).`;
      return 'El servidor rechazó el archivo. Revisa el CSV y el mapeo.';
    }
  }
  return fallback;
}

export function previewErrorMessage(error: unknown): string {
  return importErrorMessage(error, 'No pudimos revisar el archivo. Inténtalo de nuevo.');
}

export function mappingsErrorMessage(error: unknown): string {
  return importErrorMessage(error, 'No pudimos cargar tus mapeos guardados.');
}

export function saveMappingErrorMessage(error: unknown): string {
  return importErrorMessage(error, 'No pudimos guardar el mapeo. Inténtalo de nuevo.');
}
