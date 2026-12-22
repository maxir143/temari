import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ChevronRight } from 'lucide-react';
import {
  CANONICAL_PROPERTY_KINDS,
  CanonicalSpecInput,
  DELIVERY_DATE_PRECISIONS,
  DELIVERY_FINISHES,
  DELIVERY_STAGES,
  MEDIA_TYPES,
  PROPERTY_PARENT_KINDS,
  PROPERTY_SUBTYPES,
  PROPERTY_USES,
  PropertyFinancials,
  parentKindAllowed,
  projectMemberAllowed,
  propertyUpsert,
  type MediaType,
  type PropertyKind,
} from '@temari/contracts';
import { Skeleton } from '../../components/loading';
import { PageHeader } from '../../components/page-header';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';
import { Textarea } from '../../components/ui/textarea';
import { command, query } from '../../lib/api';
import { friendlyError } from '../settings/keys';
import { FinancialsEditor } from './FinancialsEditor';
import { inventoryKeys } from './keys';
import { SpecsEditor } from './SpecsEditor';
import {
  CREATE_META,
  buildCreateInput,
  buildEditInput,
  deliveryDateFromParts,
  emptyFormState,
  flattenProperties,
  issueMessages,
  mediaFailureMessage,
  FINANCIALS_SECTION_ERROR,
  SPECS_SECTION_ERROR,
  saveErrorMessage,
  stateFromProperty,
  validateForm,
  type MediaForm,
  type PropertyFormMeta,
  type PropertyFormValues,
  type PropertyGet,
  type PropertyUpsertInput,
} from './propertyFormModel';
import { useInventory } from './useInventory';
import { useVocabulary } from './useVocabulary';

// Radix no acepta SelectItem con value ''; los vacíos usan este centinela.
const NONE = 'none';

/** El vocabulario da minúsculas; los títulos de campo van en mayúscula inicial. */
const cap = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const ERROR_FIELD_IDS: Record<string, string> = {
  name: 'pf-name',
  parent_id: 'pf-parent',
  project_id: 'pf-project',
  use: 'pf-use',
  subtype: 'pf-subtype',
  description: 'pf-description',
  latitude: 'pf-latitude',
  longitude: 'pf-longitude',
  state: 'pf-state',
  city: 'pf-city',
  neighborhood: 'pf-neighborhood',
  address: 'pf-address',
  delivery_stage: 'pf-delivery-stage',
  delivery_date_precision: 'pf-delivery-date-precision',
  delivery_finish: 'pf-delivery-finish',
};

const MEDIA_TYPE_LABELS: Record<MediaType, string> = {
  image: 'Imagen',
  video: 'Video',
  audio: 'Audio',
  web_page: 'Página web',
  file: 'Archivo',
};

function focusFirstInvalidField(
  form: HTMLFormElement | null,
  errors: Record<string, string>,
  mediaRow: number | null,
): void {
  if (!form) return;
  const candidates: HTMLElement[] = [];
  for (const key of Object.keys(errors)) {
    if (key === 'financials') {
      const element = form.querySelector<HTMLElement>('[id^="pf-fin-"], [id^="pf-charge-"]');
      if (element) candidates.push(element);
      continue;
    }
    if (key === 'specs') {
      const element = form.querySelector<HTMLElement>('[id^="pf-spec-"]');
      if (element) candidates.push(element);
      continue;
    }
    if (key === 'media') {
      const element = mediaRow === null
        ? form.querySelector<HTMLElement>('[id^="pf-media-"]')
        : form.querySelector<HTMLElement>(`#pf-media-${mediaRow}-url`);
      if (element) candidates.push(element);
      continue;
    }
    if (key === 'delivery_date') {
      const element = form.querySelector<HTMLElement>('#pf-delivery-date, #pf-delivery-year');
      if (element) candidates.push(element);
      continue;
    }
    const row = /^(fin|charge)(\d+)-(.+)$/.exec(key);
    const id = ERROR_FIELD_IDS[key] ?? (row ? `pf-${row[1]}-${row[2]}-${row[3]}` : undefined);
    const element = id ? form.querySelector<HTMLElement>(`#${id}`) : null;
    if (element) candidates.push(element);
  }
  candidates.sort((a, b) =>
    (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  const first = candidates[0];
  if (!first) return;
  first.focus();
  first.scrollIntoView({ block: 'center' });
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-4 border-t border-foreground pt-4">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return <p id={id} role="alert" className="text-sm text-destructive">{message}</p>;
}

function Field({ label, htmlFor, error, hint, children }: {
  label: string;
  htmlFor: string;
  error?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      <FieldError id={`${htmlFor}-error`} message={error} />
    </div>
  );
}

export function PropertyForm({ mode, propertyId, prefill }: {
  mode: 'create' | 'edit';
  propertyId?: string;
  prefill?: { parent_id?: string; project_id?: string };
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const { label, isPending: vocabularyPending } = useVocabulary();
  // Moneda por defecto de la cuenta (misma consulta que useVocabulary: caché compartida).
  const account = useQuery({ queryKey: inventoryKeys.account, queryFn: () => query('account.me', {}) });
  const defaultCurrency = account.data?.account.country === 'ES' ? 'EUR' : 'MXN';

  // Padres y proyectos disponibles: property.list + project.list paginados
  // hasta el fin (comparte caché con el árbol de Inventario).
  const inventory = useInventory({});
  const catalog = useMemo(
    () => flattenProperties(inventory.groups.flatMap((group) => group.roots)),
    [inventory.groups],
  );
  const catalogById = useMemo(() => new Map(catalog.map((item) => [item.id, item])), [catalog]);

  const propertyQuery = useQuery({
    queryKey: ['property.get', propertyId ?? ''],
    enabled: mode === 'edit' && Boolean(propertyId),
    queryFn: () => query('property.get', { property_id: propertyId! }),
  });

  const [values, setValues] = useState<PropertyFormValues>(emptyFormState);
  const [initial, setInitial] = useState<PropertyFormValues | null>(null);
  const [meta, setMeta] = useState<PropertyFormMeta>(CREATE_META);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [mediaErrorRow, setMediaErrorRow] = useState<number | null>(null);
  const [saved, setSaved] = useState(false);
  const [created, setCreated] = useState(() =>
    mode === 'edit' && Boolean((location.state as { justCreated?: boolean } | null)?.justCreated));
  const formRef = useRef<HTMLFormElement>(null);
  const valuesRef = useRef(values);
  valuesRef.current = values;
  const initialized = useRef(false);

  const loadError = mode === 'create' ? inventory.isError : propertyQuery.isError;
  const loading = inventory.isPending || vocabularyPending || account.isPending
    || (mode === 'edit' && propertyQuery.isPending);

  useEffect(() => {
    if (initialized.current || loading) return;
    initialized.current = true;
    if (mode === 'edit' && propertyQuery.data) {
      const next = stateFromProperty(propertyQuery.data as PropertyGet, defaultCurrency);
      setValues(next.values);
      setInitial(next.values);
      setMeta(next.meta);
      return;
    }
    if (mode === 'create') {
      const next = emptyFormState();
      next.specCurrency = defaultCurrency;
      const parent = prefill?.parent_id ? catalogById.get(prefill.parent_id) : undefined;
      if (parent && parentKindAllowed(next.kind, parent.kind)) next.parent_id = parent.id;
      if (prefill?.project_id) next.project_id = prefill.project_id;
      setValues(next);
      setInitial(next);
    }
  }, [loading, mode, propertyQuery.data, catalogById, prefill?.parent_id, prefill?.project_id]);

  const mutation = useMutation({
    mutationFn: (vars: { input: PropertyUpsertInput; snapshot: PropertyFormValues }) =>
      command('property.upsert', vars.input),
    onSuccess: async (result, vars) => {
      await queryClient.invalidateQueries({ queryKey: inventoryKeys.list });
      if (mode === 'create') {
        navigate(`/inventario/${result.property_id}`, { replace: true, state: { justCreated: true } });
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ['property.get', propertyId] });
      const refreshed = propertyId
        ? queryClient.getQueryData<PropertyGet>(['property.get', propertyId])
        : undefined;
      const refreshedMeta = refreshed
        ? stateFromProperty(refreshed, defaultCurrency).meta
        : null;
      // Línea base = lo enviado: las ediciones hechas mientras guardaba siguen sucias.
      setInitial(vars.snapshot);
      // La entrega ya guardada es propia: el siguiente guardado puede limpiarla.
      setMeta((current) => ({
        ...current,
        ...(refreshedMeta
          ? {
            locationInherited: refreshedMeta.locationInherited,
            inheritedLocationText: refreshedMeta.inheritedLocationText,
            placesInherited: refreshedMeta.placesInherited,
            inheritedPlacesText: refreshedMeta.inheritedPlacesText,
            deliveryInherited: refreshedMeta.deliveryInherited,
            inheritedSpecs: refreshedMeta.inheritedSpecs,
          }
          : {}),
        hadOwnDelivery: !(refreshedMeta?.deliveryInherited ?? current.deliveryInherited)
          && !vars.snapshot.no_delivery,
      }));
      // Solo si nada cambió durante el guardado: si no, el formulario sigue sucio.
      setSaved(valuesRef.current === vars.snapshot);
      setCreated(false);
    },
  });

  const update = (patch: Partial<PropertyFormValues>): void => {
    setValues((current) => ({ ...current, ...patch }));
    setSaved(false);
    setCreated(false);
  };

  const onKindChange = (kind: PropertyKind): void => {
    // subtype y parent dependen del kind: se reinician al cambiarlo.
    update({
      kind,
      subtype: '',
      parent_id: '',
      project_id: projectMemberAllowed(kind, false) ? values.project_id : '',
    });
  };

  const onCoordChange = (which: 'latitude' | 'longitude', text: string): void => {
    update({ [which]: text } as Partial<PropertyFormValues>);
  };

  const onMediaChange = (index: number, patch: Partial<MediaForm>): void => {
    update({
      media: values.media.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)),
    });
  };

  const addMedia = (): void => {
    update({ media: [...values.media, { type: 'image', url: '', text: '' }] });
  };

  const removeMedia = (index: number): void => {
    update({ media: values.media.filter((_, rowIndex) => rowIndex !== index) });
  };

  const moveMedia = (index: number, delta: -1 | 1): void => {
    const target = index + delta;
    if (target < 0 || target >= values.media.length) return;
    const next = [...values.media];
    const item = next[index];
    if (!item) return;
    next.splice(index, 1);
    next.splice(target, 0, item);
    update({ media: next });
  };

  function showFieldErrors(errors: Record<string, string>, mediaRow: number | null = null): void {
    setFieldErrors(errors);
    setMediaErrorRow(mediaRow);
    focusFirstInvalidField(formRef.current, errors, mediaRow);
  }

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (!initial) return;
    const errors = validateForm(values, initial, meta);
    if (Object.keys(errors).length > 0) {
      showFieldErrors(errors);
      return;
    }
    const input = mode === 'create'
      ? buildCreateInput(values)
      : buildEditInput(values, initial, meta, propertyId!);
    // Validación de sección con los schemas de contratos antes de enviar.
    const sectionErrors: Record<string, string> = {};
    if (input.financials && !PropertyFinancials.safeParse(input.financials).success) {
      sectionErrors.financials = FINANCIALS_SECTION_ERROR;
    }
    if (input.specs && !(input.specs as unknown[]).every((spec) => CanonicalSpecInput.safeParse(spec).success)) {
      sectionErrors.specs = SPECS_SECTION_ERROR;
    }
    if (Object.keys(sectionErrors).length > 0) {
      showFieldErrors(sectionErrors);
      return;
    }
    const parsed = propertyUpsert.input.safeParse(input);
    if (!parsed.success) {
      const errors = issueMessages(parsed.error);
      const mediaError = mediaFailureMessage(parsed.error, input.media);
      let mediaRow: number | null = null;
      if (mediaError) {
        errors.media = mediaError.message;
        mediaRow = mediaError.row;
      }
      showFieldErrors(errors, mediaRow);
      return;
    }
    setFieldErrors({});
    mutation.mutate({ input: parsed.data as PropertyUpsertInput, snapshot: values });
  }

  if (loadError) {
    const error = mode === 'create' ? inventory.error : propertyQuery.error;
    const retry = mode === 'create' ? inventory.refetch : propertyQuery.refetch;
    return (
      <div className="h-full bg-background">
        <div className="mx-auto max-w-4xl space-y-2 p-6">
          <p className="text-sm text-muted-foreground">{friendlyError(error, 'No pudimos cargar la propiedad.')}</p>
          <Button variant="outline" onClick={() => void retry()}>Reintentar</Button>
        </div>
      </div>
    );
  }
  if (loading || !initial) {
    return (
      <div className="h-full bg-background">
        <Skeleton label="Cargando propiedad…" className="mx-auto max-w-4xl space-y-6 p-6">
          <div className="h-7 w-48 bg-foreground/10" />
          <div className="space-y-2">
            <div className="h-4 w-32 bg-foreground/10" />
            <div className="h-8 w-full bg-foreground/10" />
          </div>
          <div className="space-y-2">
            <div className="h-4 w-40 bg-foreground/10" />
            <div className="h-24 w-full bg-foreground/10" />
          </div>
        </Skeleton>
      </div>
    );
  }

  const inheritedNote = (what: string): string =>
    `Esta ${what} viene de la propiedad padre: se muestra como referencia y se edita allá.`;
  const parentOptions = catalog.filter((item) =>
    (PROPERTY_PARENT_KINDS[values.kind] as readonly string[]).includes(item.kind));
  const showParent = values.kind !== 'development';
  const showProject = !values.parent_id && projectMemberAllowed(values.kind, false);
  const locationInherited = mode === 'edit' && meta.locationInherited;
  const placesInherited = mode === 'edit' && meta.placesInherited;
  const deliveryInherited = mode === 'edit' && meta.deliveryInherited;
  const parent = values.parent_id ? catalogById.get(values.parent_id) : undefined;

  return (
    <div className="bg-background">
      <PageHeader
        title={mode === 'create' ? 'Nueva propiedad' : 'Editar propiedad'}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Link to="/inventario" className="text-primary underline underline-offset-4">
              Inventario
            </Link>
            <ChevronRight aria-hidden="true" className="size-3 text-muted-foreground" />
            <span aria-current="page" className="text-muted-foreground">
              {mode === 'create' ? 'Nueva propiedad' : (values.name || 'Editar propiedad')}
            </span>
          </span>
        }
      />
      <form ref={formRef} className="mx-auto max-w-4xl" onSubmit={submit} noValidate>
        <div className="space-y-6 px-6 pt-6">
        {created && <p role="status" className="text-sm text-foreground">Propiedad creada.</p>}

        <Section title="Datos generales">
          <div className="grid gap-4 sm:grid-cols-4">
            <div className="sm:col-span-3">
              <Field label="Nombre" htmlFor="pf-name" error={fieldErrors.name}>
                <Input
                  id="pf-name"
                  value={values.name}
                  maxLength={200}
                  onChange={(event) => update({ name: event.target.value })}
                  aria-invalid={Boolean(fieldErrors.name)}
                  aria-describedby={fieldErrors.name ? 'pf-name-error' : undefined}
                />
              </Field>
            </div>
            <Field
              label="Activa"
              htmlFor="pf-active"
              hint="Solo las propiedades activas llegan al asistente y a la búsqueda."
            >
              <Switch
                id="pf-active"
                checked={values.active}
                onCheckedChange={(checked) => update({ active: checked })}
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-4">
            <Field
              label="Tipo"
              htmlFor="pf-kind"
              hint={mode === 'edit' ? 'El tipo no se puede cambiar después de crear la propiedad.' : undefined}
            >
              <Select
                value={values.kind}
                disabled={mode === 'edit'}
                onValueChange={(value) => onKindChange(value as PropertyKind)}
              >
                <SelectTrigger id="pf-kind" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CANONICAL_PROPERTY_KINDS.map((kind) => (
                    <SelectItem key={kind} value={kind}>{cap(label(`kind.${kind}`))}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {showParent && (
              <Field
                label="Parte de"
                htmlFor="pf-parent"
                error={fieldErrors.parent_id}
              >
                {mode === 'edit' ? (
                  <p className="text-sm text-muted-foreground">
                    {parent ? `${parent.name} · ${cap(label(`kind.${parent.kind}`))}` : 'Ninguna (raíz)'}
                  </p>
                ) : (
                  <Select
                    value={values.parent_id || NONE}
                    onValueChange={(value) => update({ parent_id: value === NONE ? '' : value, project_id: '' })}
                  >
                    <SelectTrigger id="pf-parent" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>Ninguna (raíz)</SelectItem>
                      {parentOptions.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.name} · {cap(label(`kind.${item.kind}`))}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </Field>
            )}
            <Field label="Uso" htmlFor="pf-use" error={fieldErrors.use}>
              <Select
                value={values.use || NONE}
                onValueChange={(value) => update({ use: value === NONE ? '' : value })}
              >
                <SelectTrigger id="pf-use" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Sin uso</SelectItem>
                  {PROPERTY_USES.map((use) => (
                    <SelectItem key={use} value={use}>{cap(label(`use.${use}`))}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {PROPERTY_SUBTYPES[values.kind].length > 0 && (
              <Field label="Subtipo" htmlFor="pf-subtype" error={fieldErrors.subtype}>
                <Select
                  value={values.subtype || NONE}
                  onValueChange={(value) => update({ subtype: value === NONE ? '' : value })}
                >
                  <SelectTrigger id="pf-subtype" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>Sin subtipo</SelectItem>
                    {PROPERTY_SUBTYPES[values.kind].map((subtype) => (
                      <SelectItem key={subtype} value={subtype}>
                        {cap(label(`subtype.${values.kind}.${subtype}`))}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            )}
          </div>
          {showParent && (mode === 'create' ? parentOptions.length > 0 : Boolean(values.parent_id)) && (
            <p className="text-xs text-muted-foreground">
              Opcional: la ubicación y la entrega se heredan del padre.
            </p>
          )}
          {showProject && (
            <Field label="Proyecto" htmlFor="pf-project" error={fieldErrors.project_id}>
              <Select
                value={values.project_id || NONE}
                onValueChange={(value) => update({ project_id: value === NONE ? '' : value })}
              >
                <SelectTrigger id="pf-project" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Sin proyecto</SelectItem>
                  {inventory.projects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
          <Field label="Descripción" htmlFor="pf-description" error={fieldErrors.description}>
            <Textarea
              id="pf-description"
              value={values.description}
              maxLength={10_000}
              onChange={(event) => update({ description: event.target.value })}
              aria-invalid={Boolean(fieldErrors.description)}
              aria-describedby={fieldErrors.description ? 'pf-description-error' : undefined}
            />
          </Field>
        </Section>

        <Section title="Ubicación">
          {locationInherited && (
            <p className="text-xs text-muted-foreground">
              Ubicación heredada de la propiedad padre: {meta.inheritedLocationText}
            </p>
          )}
          {placesInherited && (
            <p className="text-xs text-muted-foreground">
              {meta.inheritedPlacesText
                ? `Nombres de lugar heredados de la propiedad padre: ${meta.inheritedPlacesText}.`
                : 'Nombres de lugar heredados de la propiedad padre.'}
            </p>
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Estado" htmlFor="pf-state" error={fieldErrors.state}>
              <Input
                id="pf-state"
                value={values.state}
                maxLength={120}
                onChange={(event) => update({ state: event.target.value })}
                aria-invalid={Boolean(fieldErrors.state)}
                aria-describedby={fieldErrors.state ? 'pf-state-error' : undefined}
              />
            </Field>
            <Field label="Ciudad" htmlFor="pf-city" error={fieldErrors.city}>
              <Input
                id="pf-city"
                value={values.city}
                maxLength={120}
                onChange={(event) => update({ city: event.target.value })}
                aria-invalid={Boolean(fieldErrors.city)}
                aria-describedby={fieldErrors.city ? 'pf-city-error' : undefined}
              />
            </Field>
            <Field label="Colonia" htmlFor="pf-neighborhood" error={fieldErrors.neighborhood}>
              <Input
                id="pf-neighborhood"
                value={values.neighborhood}
                maxLength={120}
                onChange={(event) => update({ neighborhood: event.target.value })}
                aria-invalid={Boolean(fieldErrors.neighborhood)}
                aria-describedby={fieldErrors.neighborhood ? 'pf-neighborhood-error' : undefined}
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Latitud" htmlFor="pf-latitude" error={fieldErrors.latitude}>
              <Input
                id="pf-latitude"
                type="number"
                step="any"
                min={-90}
                max={90}
                value={values.latitude}
                onChange={(event) => onCoordChange('latitude', event.target.value)}
                aria-invalid={Boolean(fieldErrors.latitude)}
                aria-describedby={fieldErrors.latitude ? 'pf-latitude-error' : undefined}
              />
            </Field>
            <Field label="Longitud" htmlFor="pf-longitude" error={fieldErrors.longitude}>
              <Input
                id="pf-longitude"
                type="number"
                step="any"
                min={-180}
                max={180}
                value={values.longitude}
                onChange={(event) => onCoordChange('longitude', event.target.value)}
                aria-invalid={Boolean(fieldErrors.longitude)}
                aria-describedby={fieldErrors.longitude ? 'pf-longitude-error' : undefined}
              />
            </Field>
          </div>
          <Field
            label="Dirección"
            htmlFor="pf-address"
            error={fieldErrors.address}
            hint="Incluye torre, piso o interior si aplica."
          >
            <Textarea
              id="pf-address"
              value={values.address}
              maxLength={500}
              onChange={(event) => update({ address: event.target.value })}
              aria-invalid={Boolean(fieldErrors.address)}
              aria-describedby={fieldErrors.address ? 'pf-address-error' : undefined}
            />
          </Field>
          <div className="flex items-center gap-2">
            <Switch
              id="pf-address-private"
              checked={values.address_private}
              onCheckedChange={(checked) => update({ address_private: checked })}
            />
            <Label htmlFor="pf-address-private">Dirección privada (el asistente no la comparte)</Label>
          </div>
        </Section>

        <Section title="Fotos, videos y enlaces">
          <p className="text-sm text-muted-foreground">
            El asistente ve los primeros 10 en este orden. Máximo 50, sin URLs repetidas.
          </p>
          {fieldErrors.media && (
            <p id="pf-media-error" role="alert" className="text-sm text-destructive">{fieldErrors.media}</p>
          )}
          {values.media.length === 0 && (
            <p className="text-sm text-muted-foreground">Sin enlaces.</p>
          )}
          {values.media.length > 0 && (
            <ol
              className="space-y-3"
              aria-describedby={fieldErrors.media ? 'pf-media-error' : undefined}
            >
              {values.media.map((media, index) => (
                <li key={index} className="space-y-2 border border-hairline p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">Enlace {index + 1}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={index === 0}
                        aria-label={`Subir enlace ${index + 1}`}
                        onClick={() => moveMedia(index, -1)}
                      >
                        Subir
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={index === values.media.length - 1}
                        aria-label={`Bajar enlace ${index + 1}`}
                        onClick={() => moveMedia(index, 1)}
                      >
                        Bajar
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-label={`Quitar enlace ${index + 1}`}
                        onClick={() => removeMedia(index)}
                      >
                        Quitar
                      </Button>
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
                    <Field label="Tipo" htmlFor={`pf-media-${index}-type`}>
                      <Select
                        value={media.type}
                        onValueChange={(value) => onMediaChange(index, { type: value as MediaType })}
                      >
                        <SelectTrigger id={`pf-media-${index}-type`} className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {MEDIA_TYPES.map((type) => (
                            <SelectItem key={type} value={type}>{MEDIA_TYPE_LABELS[type]}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field label="URL https" htmlFor={`pf-media-${index}-url`}>
                      <Input
                        id={`pf-media-${index}-url`}
                        type="url"
                        className="font-mono text-xs md:text-xs"
                        value={media.url}
                        placeholder="https://…"
                        maxLength={2000}
                        onChange={(event) => onMediaChange(index, { url: event.target.value })}
                        aria-invalid={Boolean(fieldErrors.media) && mediaErrorRow === index}
                        aria-describedby={Boolean(fieldErrors.media) && mediaErrorRow === index ? 'pf-media-error' : undefined}
                      />
                    </Field>
                  </div>
                  <Field label="Texto (opcional)" htmlFor={`pf-media-${index}-text`}>
                    <Textarea
                      id={`pf-media-${index}-text`}
                      value={media.text}
                      maxLength={4000}
                      onChange={(event) => onMediaChange(index, { text: event.target.value })}
                    />
                  </Field>
                </li>
              ))}
            </ol>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={values.media.length >= 50}
            onClick={addMedia}
          >
            Agregar enlace
          </Button>
        </Section>

        <Section title="Entrega">
          {deliveryInherited && <p className="text-xs text-muted-foreground">{inheritedNote('entrega')}</p>}
          <div className="flex items-center gap-2">
            <Switch
              id="pf-no-delivery"
              checked={values.no_delivery}
              disabled={deliveryInherited}
              onCheckedChange={(checked) => update({ no_delivery: checked })}
            />
            <Label htmlFor="pf-no-delivery">Sin datos de entrega</Label>
          </div>
          {!values.no_delivery && (
            <div className="space-y-4">
              <Field label="Etapa" htmlFor="pf-delivery-stage" error={fieldErrors.delivery_stage}>
                <Select
                  value={values.delivery_stage || NONE}
                  disabled={deliveryInherited}
                  onValueChange={(value) => update({ delivery_stage: value === NONE ? '' : value })}
                >
                  <SelectTrigger id="pf-delivery-stage" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>Elegir etapa</SelectItem>
                    {DELIVERY_STAGES.map((stage) => (
                      <SelectItem key={stage} value={stage}>{cap(label(`delivery_stage.${stage}`))}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field
                label="Precisión de la fecha"
                htmlFor="pf-delivery-date-precision"
                error={fieldErrors.delivery_date_precision}
              >
                <Select
                  value={values.delivery_date_precision || NONE}
                  disabled={deliveryInherited}
                  onValueChange={(value) => update({
                    delivery_date_precision: value === NONE ? '' : value,
                    // Cambiar la precisión invalida la fecha y sus partes capturadas.
                    delivery_date: '',
                    delivery_year: '',
                    delivery_quarter: '',
                  })}
                >
                  <SelectTrigger id="pf-delivery-date-precision" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>Elegir precisión</SelectItem>
                    {DELIVERY_DATE_PRECISIONS.map((precision) => (
                      <SelectItem key={precision} value={precision}>
                        {cap(label(`date_precision.${precision}`))}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              {values.delivery_date_precision === 'day' && (
                <Field label="Fecha de entrega" htmlFor="pf-delivery-date" error={fieldErrors.delivery_date}>
                  <Input
                    id="pf-delivery-date"
                    type="date"
                    value={values.delivery_date}
                    disabled={deliveryInherited}
                    onChange={(event) => update({ delivery_date: event.target.value })}
                    aria-invalid={Boolean(fieldErrors.delivery_date)}
                    aria-describedby={fieldErrors.delivery_date ? 'pf-delivery-date-error' : undefined}
                  />
                </Field>
              )}
              {values.delivery_date_precision === 'month' && (
                <Field label="Fecha de entrega" htmlFor="pf-delivery-date" error={fieldErrors.delivery_date}>
                  <Input
                    id="pf-delivery-date"
                    type="month"
                    value={values.delivery_date.slice(0, 7)}
                    disabled={deliveryInherited}
                    onChange={(event) => update({
                      delivery_date: event.target.value ? `${event.target.value}-01` : '',
                    })}
                    aria-invalid={Boolean(fieldErrors.delivery_date)}
                    aria-describedby={fieldErrors.delivery_date ? 'pf-delivery-date-error' : undefined}
                  />
                </Field>
              )}
              {values.delivery_date_precision === 'quarter' && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Año de entrega" htmlFor="pf-delivery-year" error={fieldErrors.delivery_date}>
                    <Input
                      id="pf-delivery-year"
                      type="number"
                      min={2000}
                      max={2100}
                      inputMode="numeric"
                      value={values.delivery_year}
                      disabled={deliveryInherited}
                      onChange={(event) => update({
                        delivery_year: event.target.value,
                        delivery_date: deliveryDateFromParts(event.target.value, values.delivery_quarter),
                      })}
                    />
                  </Field>
                  <Field label="Trimestre" htmlFor="pf-delivery-quarter">
                    <Select
                      value={values.delivery_quarter || NONE}
                      disabled={deliveryInherited}
                      onValueChange={(value) => {
                        const quarter = value === NONE ? '' : value;
                        update({
                          delivery_quarter: quarter,
                          delivery_date: deliveryDateFromParts(values.delivery_year, quarter),
                        });
                      }}
                    >
                      <SelectTrigger id="pf-delivery-quarter" className="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>Elegir trimestre</SelectItem>
                        {['T1', 'T2', 'T3', 'T4'].map((quarter) => (
                          <SelectItem key={quarter} value={quarter}>{quarter}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                </div>
              )}
              {values.delivery_date_precision === 'year' && (
                <Field label="Año de entrega" htmlFor="pf-delivery-year" error={fieldErrors.delivery_date}>
                  <Input
                    id="pf-delivery-year"
                    type="number"
                    min={2000}
                    max={2100}
                    inputMode="numeric"
                    value={values.delivery_year}
                    disabled={deliveryInherited}
                    onChange={(event) => update({
                      delivery_year: event.target.value,
                      delivery_date: /^\d{4}$/.test(event.target.value) ? `${event.target.value}-01-01` : '',
                    })}
                  />
                </Field>
              )}
              <Field label="Acabado" htmlFor="pf-delivery-finish" error={fieldErrors.delivery_finish}>
                <Select
                  value={values.delivery_finish || NONE}
                  disabled={deliveryInherited}
                  onValueChange={(value) => update({ delivery_finish: value === NONE ? '' : value })}
                >
                  <SelectTrigger id="pf-delivery-finish" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>Sin acabado</SelectItem>
                    {DELIVERY_FINISHES.map((finish) => (
                      <SelectItem key={finish} value={finish}>{cap(label(`finish.${finish}`))}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>
          )}
        </Section>

        <FinancialsEditor
          operations={values.financials}
          charges={values.charges}
          currency={values.specCurrency}
          label={label}
          errors={fieldErrors}
          error={fieldErrors.financials}
          onChange={(financials) => update({ financials })}
          onChargesChange={(charges) => update({ charges })}
        />
        <SpecsEditor
          kind={values.kind}
          specs={values.specs}
          inherited={meta.inheritedSpecs}
          currency={values.specCurrency}
          label={label}
          error={fieldErrors.specs}
          onSpecChange={(specs) => update({ specs })}
        />
        </div>

        {/* main tiene p-6: la barra baja 1.5rem para quedar pegada al borde real del viewport. */}
        <div className="sticky -bottom-6 mx-6 mt-6 -mb-6 flex items-center gap-3 border-t border-hairline bg-card py-3">
          <Button type="submit" disabled={mutation.isPending}>
            {mode === 'create' ? 'Crear propiedad' : 'Guardar cambios'}
          </Button>
          <Button type="button" variant="outline" asChild>
            <Link to="/inventario">Cancelar</Link>
          </Button>
          {(mutation.isError || saved) && (
            <p
              role={mutation.isError ? 'alert' : 'status'}
              className={mutation.isError ? 'text-sm text-destructive' : 'text-sm text-foreground'}
            >
              {mutation.isError ? saveErrorMessage(mutation.error) : 'Cambios guardados.'}
            </p>
          )}
        </div>
      </form>
    </div>
  );
}
