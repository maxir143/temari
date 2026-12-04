/**
 * shortcut: hand-copied from the contracts catalog, replace with a query when the catalog changes often
 * Only public events: webhook.create rejects internal ones.
 */
export const eventTypes = [
  { value: 'temari.account.created.v1', label: 'Cuenta creada' },
  { value: 'temari.appointment.booked.v1', label: 'Cita agendada' },
  { value: 'temari.appointment.cancelled.v1', label: 'Cita cancelada' },
  { value: 'temari.lead.ingested.v1', label: 'Lead recibido' },
  { value: 'temari.lead.reinquired.v1', label: 'Lead consultado de nuevo' },
  { value: 'temari.lead.opt_out_requested.v1', label: 'Solicitud de baja' },
  { value: 'temari.lead.opted_out.v1', label: 'Lead dado de baja' },
  { value: 'temari.lead.opt_out_resolved.v1', label: 'Solicitud de baja resuelta' },
  { value: 'temari.lead.qualified.v1', label: 'Lead calificado' },
  { value: 'temari.lead.handed_off.v1', label: 'Lead derivado a una persona' },
  { value: 'temari.lead.assistant_resumed.v1', label: 'Asistente reanudado' },
  { value: 'temari.inbound.blocked.v1', label: 'Registro entrante bloqueado' },
  { value: 'temari.message.received.v1', label: 'Mensaje recibido' },
  { value: 'temari.message.status_changed.v1', label: 'Estado de mensaje cambiado' },
] as const;
