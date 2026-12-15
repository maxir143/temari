import type { VocabularyEntry, VocabularyKey } from './keys.ts';

/** Delta over `es-MX`: only the keys whose word differs in Spain. */
export const ES_ES_VOCABULARY: Partial<Record<VocabularyKey, VocabularyEntry>> = {
  'kind.development': { label: 'promoción' },

  'subtype.terrain.urban_lot': { label: 'solar urbano' },
  'subtype.unit.apartment': { label: 'piso' },
  'subtype.unit.penthouse': { label: 'ático' },
  'subtype.unit.ground_floor': { label: 'bajo' },
  'subtype.unit.parking': { label: 'plaza de garaje' },
  'subtype.unit.storage': { label: 'trastero' },
  'subtype.unit.room': { label: 'habitación' },
  'subtype.building.warehouse': { label: 'nave industrial', aliases: ['almacén'] },

  'spec.bedrooms': { label: 'dormitorios', aliases: ['habitaciones'] },
  'spec.half_bathrooms': { label: 'aseos' },
  'spec.parking_spaces': { label: 'plazas de garaje', aliases: ['aparcamiento', 'garaje'] },
  'spec.service_rooms': { label: 'habitaciones de servicio' },
  'spec.storage_room': { label: 'trastero' },
  'spec.elevator': { label: 'ascensor' },
  'spec.storage_area': { label: 'superficie de trastero' },
  'spec.pool': { label: 'piscina' },
  'spec.playground': { label: 'zona de juegos' },
  'spec.bbq_area': { label: 'zona de barbacoa' },
  'spec.ev_charging': { label: 'punto de recarga para vehículos eléctricos' },
  'spec.visitor_parking': { label: 'aparcamiento para visitas' },
  'spec.padel_court': { label: 'pista de pádel' },
  'spec.tennis_court': { label: 'pista de tenis' },

  'charge.maintenance_fee': { label: 'gastos de comunidad' },
  'charge.property_tax': { label: 'IBI', aliases: ['impuesto sobre bienes inmuebles'] },
  'charge.deposit': { label: 'fianza' },
  'charge.agency_fee': { label: 'honorarios de agencia' },
  'charge_period.once': { label: 'pago único' },
  'charge_period.month': { label: 'mensual' },
  'charge_period.quarter': { label: 'trimestral' },
  'charge_period.year': { label: 'anual' },

  'operation.rental': { label: 'alquiler' },
  'operation.price_on_request': { label: 'precio a consultar' },

  'financing.cash': { label: 'al contado' },
  'financing.bank_loan': { label: 'financiación bancaria' },
  'financing.developer': { label: 'financiación del promotor' },

  'delivery_stage.presale': { label: 'sobre plano' },
  'finish.finished': { label: 'acabado' },
};
