import { ApiError } from '../../lib/api';

export function connectErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 503 && error.code.endsWith('_not_configured')) {
      return 'Esta integración aún no está disponible.';
    }
    if (error.code === 'forbidden') {
      return 'No tienes permiso para conectar esta fuente.';
    }
  }
  return 'No pudimos iniciar la conexión. Inténtalo de nuevo.';
}

export const WEBHOOK_FORBIDDEN = 'Solo el dueño o un admin puede gestionar webhooks.';

export function webhookCreateErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.code === 'invalid_input') {
    if (error.reason === 'url_blocked' || error.issues?.some((issue) => issue.path?.[0] === 'url')) {
      return 'La URL debe ser https y apuntar a un servidor público.';
    }
    if (error.reason === 'webhook_limit') {
      return 'Llegaste al máximo de 10 webhooks activos.';
    }
  }
  return webhookErrorMessage(error, 'No pudimos crear el webhook. Inténtalo de nuevo.');
}

export function webhookErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.code === 'forbidden') return WEBHOOK_FORBIDDEN;
  return fallback;
}

export function saveErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.code === 'forbidden') {
    return 'No tienes permiso para guardar estos ajustes.';
  }
  return fallback;
}

export function secretErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.code === 'invalid_input') {
    if (error.reason === 'secret_in_use') {
      return 'Quita primero los modelos que usan esta clave.';
    }
    if (error.reason === 'already_configured') {
      return 'Ya existe una clave con ese proveedor y nombre.';
    }
  }
  return saveErrorMessage(error, fallback);
}

export function knowledgeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.code === 'forbidden') return 'No tienes permiso para gestionar el conocimiento.';
    if (error.code === 'invalid_input') {
      if (error.reason === 'knowledge_note_limit') {
        return 'Llegaste al máximo de 500 notas. Elimina una para agregar otra.';
      }
      return 'El título debe tener entre 1 y 120 caracteres y el contenido entre 1 y 4000.';
    }
    if (error.code === 'not_found') return 'La nota ya no existe. Actualiza la lista.';
  }
  return fallback;
}

export function mcpServerErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.code === 'forbidden') {
      return 'Solo el dueño o un admin puede gestionar servidores MCP.';
    }
    if (error.code === 'invalid_input') {
      if (error.reason === 'url_blocked') {
        return 'La URL debe ser https y apuntar a un servidor público.';
      }
      if (error.reason === 'already_configured') {
        return 'Ya existe un servidor MCP con ese nombre.';
      }
      if (error.reason === 'mcp_server_limit') {
        return 'Llegaste al máximo de 10 servidores MCP.';
      }
      return 'Revisa el nombre, la URL, la clave y las herramientas.';
    }
    if (error.code === 'not_found') {
      return 'El servidor ya no existe. Actualiza la lista.';
    }
  }
  return fallback;
}
