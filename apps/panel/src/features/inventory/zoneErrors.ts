import { ApiError } from '../../lib/api';
import { friendlyError } from '../settings/keys';

/** El comando responde con invalid_input; la API puede omitir el reason del núcleo. */
export function zoneSaveErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.code === 'forbidden') return 'No tienes permiso para gestionar zonas.';
    if (error.code === 'not_found') return 'La zona ya no existe. Actualiza la lista.';
    if (error.code === 'invalid_input') {
      if (error.reason === 'zone_name_taken') {
        return 'Ese nombre o alias ya lo usa otra zona. Los nombres y alias deben ser únicos.';
      }
      if (error.reason === 'zone_name_required') return 'Escribe el nombre de la zona.';
      if (error.reason === 'zone_members_required') {
        return 'Agrega al menos un lugar con Estado, Ciudad o Colonia.';
      }
      if (error.reason === 'zone_ref_mismatch') {
        return 'Los datos de la zona no coinciden con la zona que estás editando.';
      }
      if (error.issues && error.issues.length > 0) {
        return 'Revisa los datos de la zona: nombre de 1 a 80, hasta 20 alias y lugares con al menos un valor.';
      }
      return 'No pudimos guardar la zona. Inténtalo de nuevo.';
    }
  }
  return friendlyError(error, fallback);
}

export function zoneDeleteErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.code === 'forbidden') return 'No tienes permiso para gestionar zonas.';
    if (error.code === 'not_found') return 'La zona ya no existe. Actualiza la lista.';
  }
  return friendlyError(error, fallback);
}
