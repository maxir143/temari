import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LIMITS, type CsvTarget, type CsvDuplicateStrategy } from '@temari/contracts';
import { Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Skeleton } from '../components/loading';
import { PageHeader } from '../components/page-header';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Label } from '../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select';
import {
  fetchCsvFile,
  fetchCsvFiles,
  previewCsvFile,
  retryCsvFile,
  setCsvFileStrategy,
  startCsvFile,
  testCsvFile,
  uploadCsvFile,
  type CsvFile,
  type CsvFileRow,
  type CsvTestResult,
} from '../features/import/api';
import { ColumnMappingRow } from '../features/import/ColumnMappingRow';
import { detectDelimiter, parseHeaderRow } from '../features/import/csv-headers';
import { CATEGORY_LABELS, FileList } from '../features/import/FileList';
import { FileResults } from '../features/import/FileResults';
import { importErrorMessage } from '../features/import/errors';
import { importKeys } from '../features/import/keys';
import { MappedPreview } from '../features/import/MappedPreview';
import {
  buildMapping,
  emptyFields,
  fieldLabel,
  fieldsFromMapping,
  mappingIssues,
  requiredGroupIssues,
  type FieldDraft,
} from '../features/import/mapping';
import { SourceTrace } from '../features/import/SourceTrace';
import {
  countsLabel,
  duplicatesLabel,
  FILE_STATUS_LABELS,
  FILE_STATUS_VARIANTS,
  isSettled,
  startBlockedReason,
} from '../features/import/status';
import { downloadTemplate } from '../features/import/templates';
import { useDebounced } from '../features/import/useDebounced';

type View = 'list' | 'wizard' | 'file';
type Step =
  | 'upload'
  | 'mapping'
  | 'preview'
  | 'test'
  | 'confirm'
  | 'progress'
  | 'results'
  | 'nothing';

const STEPS: { id: Step; label: string }[] = [
  { id: 'upload', label: 'Subir archivo' },
  { id: 'mapping', label: 'Mapear columnas' },
  { id: 'preview', label: 'Vista previa' },
  { id: 'test', label: 'Probar' },
  { id: 'confirm', label: 'Confirmar' },
  { id: 'progress', label: 'Cargar' },
  { id: 'results', label: 'Resultado' },
];

/** Mismo límite que el contrato `csv_file.upload` (5 MB de texto). */
const MAX_CSV_CHARS = LIMITS.csvChars;
const PREVIEW_SIZE = 10;

/** Qué hace la carga con una fila cuyo contacto ya pertenece a un lead. */
const STRATEGY_LABELS: Record<CsvDuplicateStrategy, string> = {
  append: 'Agregar consulta',
  fill_blanks: 'Completar blancos',
  overwrite: 'Sobrescribir',
};

function randomSeed(): number {
  return Math.floor(Math.random() * 4_294_967_295);
}

export function ImportPage() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<View>('list');
  const [step, setStep] = useState<Step>('upload');
  const [fileError, setFileError] = useState<string | null>(null);

  // Asistente de importación nueva.
  const [fileId, setFileId] = useState<string | null>(null);
  const [fileName, setFileName] = useState('');
  const [category, setCategory] = useState<CsvTarget>('lead');
  const [columns, setColumns] = useState<string[]>([]);
  const [fields, setFields] = useState<FieldDraft[]>([]);
  const [provenTemplate, setProvenTemplate] = useState<string | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const [seed, setSeed] = useState(randomSeed);
  const [offset, setOffset] = useState(0);
  const [test, setTest] = useState<CsvTestResult | null>(null);
  // Lo que el servidor guardó al subir: filas nuevas y filas que ya existían.
  const [uploaded, setUploaded] = useState<{ row_count: number; duplicate_count: number } | null>(null);
  // Estrategia elegida en el paso de prueba; null = la del archivo en el servidor.
  const [strategyOverride, setStrategyOverride] = useState<CsvDuplicateStrategy | null>(null);

  // Detalle del historial.
  const [detailId, setDetailId] = useState<string | null>(null);
  const [extraRows, setExtraRows] = useState<CsvFileRow[]>([]);
  // `undefined` = aún no se pidió otra página; `null` = no hay más filas.
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step, view]);

  const filesQuery = useQuery({ queryKey: importKeys.files, queryFn: fetchCsvFiles });
  const wizardTracking = view === 'wizard' && (step === 'progress' || step === 'results');
  // El paso de prueba también lee el archivo: la estrategia de duplicados vive ahí.
  const wizardReading = wizardTracking || (view === 'wizard' && step === 'test');
  const activeFileId = view === 'file' ? detailId : wizardReading ? fileId : null;

  const fileQuery = useQuery({
    queryKey: importKeys.file(activeFileId ?? 'none'),
    queryFn: () => fetchCsvFile({ file_id: activeFileId!, limit: 50 }),
    enabled: Boolean(activeFileId),
    refetchInterval: (result) =>
      result.state.data?.file.status === 'loading' ? 2000 : false,
  });

  // La carga asíncrona termina fuera de la petición: al asentarse pasamos a resultados.
  useEffect(() => {
    if (view !== 'wizard' || step !== 'progress') return;
    const file = fileQuery.data?.file;
    if (!file || !isSettled(file.status)) return;
    setStep('results');
    void queryClient.invalidateQueries({ queryKey: importKeys.files });
  }, [view, step, fileQuery.data, queryClient]);

  const mapping = useMemo(() => buildMapping(fields), [fields]);
  const issues = useMemo(() => mappingIssues(fields), [fields]);
  const requiredIssues = useMemo(() => requiredGroupIssues(category, fields), [category, fields]);
  const mappingKey = useMemo(() => JSON.stringify(mapping), [mapping]);
  const debouncedKey = useDebounced(mappingKey, 400);
  const debouncedMapping = useMemo(() => JSON.parse(debouncedKey) as typeof mapping, [debouncedKey]);

  const previewEnabled =
    view === 'wizard' &&
    Boolean(fileId) &&
    (step === 'mapping' || step === 'preview' || step === 'test') &&
    mapping.fields.length > 0 &&
    issues.length === 0;

  const preview = useQuery({
    queryKey: importKeys.preview(`${fileId ?? ''}|${debouncedKey}|${seed}|${offset}`),
    queryFn: () => previewCsvFile({
      file_id: fileId!,
      mapping: debouncedMapping,
      seed,
      offset,
      size: PREVIEW_SIZE,
      trace: true,
    }),
    enabled: previewEnabled,
    retry: false,
    staleTime: Infinity,
  });

  const uploadMutation = useMutation({
    mutationFn: uploadCsvFile,
    gcTime: 0,
    onSuccess: async (result, input) => {
      const suggestion = result.suggested_template;
      setFileId(result.file_id);
      setUploaded({ row_count: result.row_count, duplicate_count: result.duplicate_count });
      // El contrato no devuelve las columnas: se leen del texto con el mismo criterio del servidor.
      setColumns(parseHeaderRow(input.csv, input.delimiter));
      setFields(suggestion ? fieldsFromMapping(input.category, suggestion.mapping) : emptyFields(input.category));
      // Solo una plantilla ya probada (mismo hash) se salta el mapeo.
      setProvenTemplate(suggestion?.proven ? suggestion.name : null);
      setAdjusting(false);
      setSeed(randomSeed());
      setOffset(0);
      setTest(null);
      setStrategyOverride(null);
      // Todas las filas ya estaban importadas: no hay nada que mapear ni cargar.
      setStep(result.row_count === 0 && result.duplicate_count > 0 ? 'nothing' : 'mapping');
      setView('wizard');
      await queryClient.invalidateQueries({ queryKey: importKeys.files });
    },
  });

  const testMutation = useMutation({
    mutationFn: testCsvFile,
    gcTime: 0,
    onSuccess: (result) => setTest(result),
  });

  const startMutation = useMutation({
    mutationFn: startCsvFile,
    gcTime: 0,
    onSuccess: async () => {
      setStep('progress');
      await queryClient.invalidateQueries({ queryKey: importKeys.files });
    },
  });

  // Se dispara al elegir; no toca el resultado del test, solo la carga siguiente.
  const strategyMutation = useMutation({
    mutationFn: (input: { fileId: string; strategy: CsvDuplicateStrategy }) =>
      setCsvFileStrategy(input.fileId, input.strategy),
    gcTime: 0,
    onSuccess: async (_result, input) => {
      await queryClient.invalidateQueries({ queryKey: importKeys.file(input.fileId) });
      await queryClient.invalidateQueries({ queryKey: importKeys.files });
    },
  });

  const retryMutation = useMutation({
    mutationFn: (input: { fileId: string; scope: 'failed' | 'all' }) =>
      retryCsvFile(input.fileId, input.scope),
    gcTime: 0,
    onSuccess: async (_result, input) => {
      await queryClient.invalidateQueries({ queryKey: importKeys.files });
      await queryClient.invalidateQueries({ queryKey: importKeys.file(input.fileId) });
      setExtraRows([]);
      setCursor(undefined);
      setStep('progress');
    },
  });

  function resetWizard() {
    setView('wizard');
    setStep('upload');
    setFileId(null);
    setFileName('');
    setColumns([]);
    setFields([]);
    setProvenTemplate(null);
    setAdjusting(false);
    setSeed(randomSeed());
    setOffset(0);
    setTest(null);
    setUploaded(null);
    setStrategyOverride(null);
    setFileError(null);
    uploadMutation.reset();
    testMutation.reset();
    startMutation.reset();
    retryMutation.reset();
    strategyMutation.reset();
  }

  async function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileError(null);
    const content = await file.text();
    if (content.length > MAX_CSV_CHARS) {
      setFileError('El archivo supera los 5 MB. Divide el CSV en partes más pequeñas.');
      return;
    }
    const headers = parseHeaderRow(content, detectDelimiter(content));
    if (headers.length === 0) {
      setFileError('No encontramos la fila de encabezados del CSV.');
      return;
    }
    setFileName(file.name);
    uploadMutation.mutate({ name: file.name, category, csv: content, delimiter: detectDelimiter(content) });
  }

  function onCategoryChange(next: CsvTarget) {
    setCategory(next);
    setColumns([]);
    setFields([]);
    setProvenTemplate(null);
    setFileId(null);
    setTest(null);
    setUploaded(null);
    setStrategyOverride(null);
    uploadMutation.reset();
  }

  function updateField(index: number, next: FieldDraft) {
    setFields((current) => current.map((field, position) => (position === index ? next : field)));
    // Cambiar el mapeo invalida la prueba: el servidor también lo exige.
    setTest(null);
    testMutation.reset();
  }

  function openFile(id: string) {
    setDetailId(id);
    setView('file');
    setExtraRows([]);
    setCursor(undefined);
  }

  async function fixMapping(file: CsvFile) {
    setFileError(null);
    if (!file.mapping) {
      setFileError('Este archivo no tiene mapeo guardado. Vuelve a subirlo para mapearlo.');
      return;
    }
    try {
      // El detalle tampoco devuelve las columnas de origen: se reconstruyen desde la traza.
      const sample = await previewCsvFile({
        file_id: file.id,
        mapping: file.mapping,
        seed: 0,
        offset: 0,
        size: 1,
        trace: true,
      });
      const traced = Object.values(sample.rows[0]?.trace ?? {}).flatMap((entry) =>
        (entry.source?.columns ?? []).map((column) => column.column),
      );
      setColumns([...new Set([...traced, ...sample.unmapped])]);
      setFields(fieldsFromMapping(file.category, file.mapping));
      setCategory(file.category);
      setFileId(file.id);
      setFileName(file.name);
      setProvenTemplate(null);
      setTest(null);
      setUploaded(null);
      setStrategyOverride(null);
      setAdjusting(true);
      setSeed(randomSeed());
      setOffset(0);
      setStep('mapping');
      setView('wizard');
    } catch (error) {
      setFileError(importErrorMessage(error, 'No pudimos revisar el archivo. Inténtalo de nuevo.'));
    }
  }

  async function loadMoreRows() {
    if (!detailId || cursor === null) return;
    const from = cursor ?? fileQuery.data?.next_cursor;
    if (!from) return;
    try {
      const page = await fetchCsvFile({ file_id: detailId, cursor: from, limit: 50 });
      setExtraRows((current) => [...current, ...page.rows]);
      setCursor(page.next_cursor);
    } catch {
      setFileError('No pudimos cargar más filas. Inténtalo de nuevo.');
    }
  }

  const mappedCount = mapping.fields.length;
  const mappedColumns = new Set(mapping.fields.flatMap((field) => field.columns));
  const unmappedColumns = columns.filter((column) => !mappedColumns.has(column));
  const unmappedCount = unmappedColumns.length;
  const duplicateStrategy: CsvDuplicateStrategy =
    strategyOverride ?? fileQuery.data?.file.duplicate_strategy ?? 'append';
  const sampleRow = preview.data?.rows[0];
  const previewRows = preview.data?.rows ?? [];
  const startBlocked = startBlockedReason(test) !== null;
  const errorBanner =
    fileError ??
    (uploadMutation.error
      ? importErrorMessage(uploadMutation.error, 'No pudimos subir el archivo. Inténtalo de nuevo.')
      : null);

  const trackedFile = fileQuery.data?.file;
  const stepIndex = step === 'nothing' ? 1 : STEPS.findIndex((entry) => entry.id === step);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Importaciones"
        description="Sube un CSV de leads o propiedades, revisa el mapeo y carga las filas en segundo plano."
        actions={
          view !== 'wizard' && (
            <Button onClick={resetWizard}>
              <Plus aria-hidden />
              Nueva importación
            </Button>
          )
        }
      />

      {errorBanner && (
        <p role="alert" className="border border-destructive p-3 text-sm text-destructive">
          {errorBanner}
        </p>
      )}

      <h2 ref={headingRef} tabIndex={-1} className="sr-only">
        {view === 'list'
          ? 'Historial de importaciones'
          : view === 'file'
            ? 'Detalle del archivo'
            : STEPS.find((item) => item.id === step)?.label ?? 'Nada por importar'}
      </h2>

      {view === 'list' && (
        <Card className="gap-4">
          <CardHeader>
            <CardTitle>Historial</CardTitle>
            <CardDescription>
              Cada archivo conserva su estado, sus filas cargadas y las que fallaron.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {filesQuery.isPending && <Skeleton label="Cargando importaciones…" className="h-16" />}
            {filesQuery.isError && (
              <div role="alert" className="space-y-2 text-sm">
                <p>{importErrorMessage(filesQuery.error, 'No pudimos cargar tus importaciones.')}</p>
                <Button variant="outline" size="sm" onClick={() => void filesQuery.refetch()}>
                  Reintentar
                </Button>
              </div>
            )}
            {filesQuery.data && <FileList files={filesQuery.data.items} onOpen={openFile} />}
          </CardContent>
        </Card>
      )}

      {view === 'wizard' && (
        <div className="space-y-2">
          <p className="text-sm font-medium">
            Paso {stepIndex + 1} de {STEPS.length} ·{' '}
            {STEPS.find((item) => item.id === step)?.label ?? 'Nada por importar'}
          </p>
          <div
            role="progressbar"
            aria-valuemin={1}
            aria-valuemax={STEPS.length}
            aria-valuenow={stepIndex + 1}
            aria-valuetext={`Paso ${stepIndex + 1} de ${STEPS.length}: ${STEPS.find((item) => item.id === step)?.label ?? 'Nada por importar'}`}
            aria-label="Progreso de la importación"
            className="h-1 w-full bg-muted"
          >
            <div
              className="h-full bg-primary"
              style={{ width: `${((stepIndex + 1) / STEPS.length) * 100}%` }}
            />
          </div>
        </div>
      )}

      {view === 'wizard' && step === 'upload' && (
        <Card className="gap-4">
          <CardHeader>
            <CardTitle>Sube tu archivo</CardTitle>
            <CardDescription>
              CSV con encabezados en la primera fila. Hasta 5 MB. Las columnas se detectan al subirlo.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1">
              <Label htmlFor="csv-file">Archivo CSV</Label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  id="csv-file"
                  type="file"
                  accept=".csv,text/csv"
                  disabled={uploadMutation.isPending}
                  aria-invalid={Boolean(fileError)}
                  aria-describedby="csv-file-name"
                  className="sr-only"
                  tabIndex={-1}
                  onChange={(event) => void onFileChange(event)}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={uploadMutation.isPending}
                  onClick={() => fileInputRef.current?.click()}
                >
                  Elegir archivo
                </Button>
                <p id="csv-file-name" className="text-xs text-muted-foreground">
                  {uploadMutation.isPending
                    ? `Subiendo ${fileName || 'el archivo'}…`
                    : (fileName || 'Ningún archivo elegido')}
                </p>
              </div>
            </div>

            <div className="space-y-1">
              <Label htmlFor="csv-target">Importar como</Label>
              <Select value={category} onValueChange={(value) => onCategoryChange(value as CsvTarget)}>
                <SelectTrigger id="csv-target" size="sm" className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="lead">Leads</SelectItem>
                  <SelectItem value="property">Propiedades</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Elige el tipo antes de subir: define qué campos se pueden mapear.
              </p>
            </div>

            <div className="space-y-2 border-t border-hairline pt-3">
              <p className="text-sm">¿No tienes archivo? Descarga una plantilla vacía con las columnas que Temari reconoce.</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => downloadTemplate('lead')}>
                  Descargar plantilla leads
                </Button>
                <Button variant="outline" size="sm" onClick={() => downloadTemplate('property')}>
                  Descargar plantilla propiedades
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 border-t border-hairline pt-3">
              <Button
                variant="outline"
                onClick={() => {
                  resetWizard();
                  setView('list');
                }}
              >
                Ver historial
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {view === 'wizard' && step === 'mapping' && (
        <Card className="gap-4">
          <CardHeader>
            <CardTitle>Mapeo de columnas</CardTitle>
            <CardDescription>
              {fileName || 'Tu archivo'} · {CATEGORY_LABELS[category].toLowerCase()} ·{' '}
              {columns.length} {columns.length === 1 ? 'columna' : 'columnas'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {uploaded && uploaded.duplicate_count > 0 && (
              <p role="status" className="border border-hairline bg-card p-3 text-sm">
                {duplicatesLabel(uploaded.duplicate_count)}. Se{' '}
                {uploaded.row_count === 1
                  ? 'cargará 1 fila nueva'
                  : `cargarán ${uploaded.row_count} filas nuevas`}
                .
              </p>
            )}
            {provenTemplate ? (
              <p role="status" className="border border-hairline bg-card p-3 text-sm">
                Plantilla probada aplicada: <span className="font-semibold">{provenTemplate}</span>. Las
                columnas de este archivo coinciden con una plantilla que ya funcionó, así que no hace
                falta volver a mapear.
              </p>
            ) : (
              <div className="space-y-1">
                <p className="text-sm text-muted-foreground">
                  {mappedCount} {mappedCount === 1 ? 'campo mapeado' : 'campos mapeados'} ·{' '}
                  {unmappedCount} {unmappedCount === 1 ? 'columna sin mapear' : 'columnas sin mapear'}
                  {unmappedCount > 0 && ' (no se guardan)'}.
                </p>
                {unmappedCount > 0 && (
                  <details className="text-xs text-muted-foreground">
                    <summary className="cursor-pointer">Ver columnas</summary>
                    <ul className="mt-1 flex flex-wrap gap-1">
                      {unmappedColumns.map((column) => (
                        <li key={column} className="border border-hairline px-1 font-mono">
                          {column.trim() === '' ? '(columna sin nombre)' : column}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            )}

            {requiredIssues.length > 0 && (
              <div role="alert" className="space-y-1 border border-destructive p-3 text-sm text-destructive">
                <p className="font-semibold">Mapeo incompleto:</p>
                <ul className="list-disc pl-5">
                  {requiredIssues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              </div>
            )}

            {issues.length > 0 && (
              <div role="alert" className="space-y-1 border border-destructive p-3 text-sm text-destructive">
                <p className="font-semibold">Termina el mapeo para continuar:</p>
                <ul className="list-disc pl-5">
                  {issues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              </div>
            )}

            {!provenTemplate && (
              <div className="space-y-3">
                <Button variant="outline" size="sm" onClick={() => setAdjusting((current) => !current)}>
                  {adjusting ? 'Ocultar mapeo' : 'Ajustar mapeo'}
                </Button>

                {adjusting && (
                  <ul aria-label="Campos de destino" className="space-y-2">
                    {fields.map((field, index) => (
                      <ColumnMappingRow
                        key={field.target}
                        field={field}
                        target={category}
                        columns={columns}
                        trace={sampleRow?.trace?.[field.target]}
                        sampleLoading={preview.isPending || preview.isFetching}
                        sampleError={sampleRow?.errors.find((error) => error.startsWith(`${field.target}:`))}
                        onChange={(next) => updateField(index, next)}
                      />
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  resetWizard();
                  setView('list');
                }}
              >
                Cancelar
              </Button>
              <Button disabled={issues.length > 0} onClick={() => setStep('preview')}>
                Continuar
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {view === 'wizard' && step === 'nothing' && uploaded && (
        <Card className="gap-4">
          <CardHeader>
            <CardTitle>Nada por importar</CardTitle>
            <CardDescription>
              {fileName || 'Tu archivo'} no aporta filas nuevas a esta cuenta.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <p role="status" className="border border-hairline bg-card p-3 text-sm">
              {duplicatesLabel(uploaded.duplicate_count)}. No hay nada que mapear ni cargar.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={resetWizard}>Importar otro archivo</Button>
              <Button variant="outline" onClick={() => setView('list')}>
                Volver al historial
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {view === 'wizard' && step === 'preview' && (
        <Card className="gap-4">
          <CardHeader>
            <CardTitle>Vista previa</CardTitle>
            <CardDescription>
              Muestra aleatoria reproducible de {PREVIEW_SIZE} filas. Barajar cambia la semilla;
              desplazar avanza por el archivo.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => setSeed(randomSeed())}>
                Barajar
              </Button>
              <Button variant="outline" size="sm" onClick={() => setOffset((current) => current + PREVIEW_SIZE)}>
                Desplazar
              </Button>
              <Button variant="ghost" size="sm" disabled={offset === 0} onClick={() => setOffset(0)}>
                Volver al inicio
              </Button>
            </div>

            <MappedPreview
              data={preview.data}
              fields={fields}
              target={category}
              isPending={preview.isPending && issues.length === 0}
              isError={preview.isError}
              error={preview.error}
              onRetry={() => void preview.refetch()}
            />

            {sampleRow && (
              <section aria-label="Origen y transformaciones" className="space-y-2">
                <h3 className="text-sm font-semibold">Cómo se forma cada valor</h3>
                <ul className="space-y-1">
                  {mapping.fields.map((field) => (
                    <li key={field.target} className="grid gap-1 sm:grid-cols-[10rem_minmax(0,1fr)]">
                      <span className="text-xs text-muted-foreground">
                        {fieldLabel(category, field.target)}
                      </span>
                      <SourceTrace
                        trace={sampleRow.trace?.[field.target]}
                        mode={field.mode}
                        loading={preview.isFetching}
                        error={sampleRow.errors.find((error) => error.startsWith(`${field.target}:`))}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {previewRows.some((row) => row.errors.length > 0) && (
              <p role="alert" className="text-sm text-destructive">
                Hay filas de la muestra con errores de transformación. Corrige el mapeo antes de probar.
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setStep('mapping')}>Volver</Button>
              <Button disabled={!preview.data || preview.isFetching} onClick={() => setStep('test')}>
                Continuar
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {view === 'wizard' && step === 'test' && (
        <Card className="gap-4">
          <CardHeader>
            <CardTitle>Prueba la importación</CardTitle>
            <CardDescription>
              El servidor prueba el mapeo completo y guarda el resultado. Sin prueba superada no se
              puede cargar el archivo.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Button
              disabled={testMutation.isPending || issues.length > 0 || mapping.fields.length === 0}
              onClick={() => testMutation.mutate({ file_id: fileId!, mapping, seed })}
            >
              {testMutation.isPending ? 'Probando…' : 'Probar importación'}
            </Button>

            {testMutation.isError && (
              <p role="alert" className="text-sm text-destructive">
                {importErrorMessage(testMutation.error, 'No pudimos probar el archivo. Inténtalo de nuevo.')}
              </p>
            )}

            {test &&
              (test.duplicates.in_file.length > 0 || test.duplicates.existing.length > 0) && (
                <div className="space-y-2 border border-hairline bg-card p-3 text-sm">
                  <p role="status">
                    {[
                      test.duplicates.in_file.length > 0
                        ? `${test.duplicates.in_file.length} ${
                            test.duplicates.in_file.length === 1
                              ? 'par de filas duplicadas'
                              : 'pares de filas duplicadas'
                          } en el archivo`
                        : null,
                      test.duplicates.existing.length > 0
                        ? `${test.duplicates.existing.length} ${
                            test.duplicates.existing.length === 1
                              ? 'fila coincide'
                              : 'filas coinciden'
                          } con leads ya cargados`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Label htmlFor="csv-duplicate-strategy">Al cargar duplicados</Label>
                    <Select
                      value={duplicateStrategy}
                      onValueChange={(value) => {
                        const next = value as CsvDuplicateStrategy;
                        setStrategyOverride(next);
                        if (fileId) strategyMutation.mutate({ fileId, strategy: next });
                      }}
                    >
                      <SelectTrigger id="csv-duplicate-strategy" size="sm" className="w-48">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(STRATEGY_LABELS).map(([value, label]) => (
                          <SelectItem key={value} value={value}>{label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {strategyMutation.isError && (
                    <p role="alert" className="text-destructive">
                      {importErrorMessage(strategyMutation.error, 'No pudimos guardar la estrategia.')}
                    </p>
                  )}
                </div>
              )}

            {test?.passed && (
              <div role="status" className="space-y-1 border border-green p-3 text-sm">
                <p>
                  Prueba superada: sin errores de mapeo en {test.tested}{' '}
                  {test.tested === 1 ? 'fila probada' : 'filas probadas'}. Ya puedes cargar el archivo.
                </p>
                <p className="text-muted-foreground">
                  La prueba solo mira el mapeo: las filas sin teléfono ni correo pueden fallar al
                  cargar y quedan marcadas para reintentar.
                </p>
              </div>
            )}

            {test && !test.passed && (
              <div className="space-y-3">
                <p role="alert" className="border border-destructive p-3 text-sm text-destructive">
                  La prueba encontró {test.error_rows.length}{' '}
                  {test.error_rows.length === 1 ? 'fila con errores' : 'filas con errores'} de mapeo.
                </p>
                {test.error_rows.length > 0 && (
                  <div className="overflow-x-auto border border-hairline">
                    <table className="w-full text-left text-xs">
                      <caption className="sr-only">Filas con errores en la prueba</caption>
                      <thead>
                        <tr className="border-b border-hairline">
                          <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">Fila</th>
                          <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">Errores</th>
                        </tr>
                      </thead>
                      <tbody>
                        {test.error_rows.slice(0, 20).map((row) => (
                          <tr key={row.row_index} className="border-b border-hairline last:border-b-0 align-top">
                            <th scope="row" className="px-2 py-1 font-mono font-normal text-muted-foreground">
                              {row.row_index}
                            </th>
                            <td className="px-2 py-1 text-destructive">{row.errors.join(' · ')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {test.column_summary.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">Errores por campo de destino</p>
                    <ul className="flex flex-wrap gap-1">
                      {test.column_summary.map((entry) => (
                        <li key={entry.target}>
                          <Badge variant="outline">
                            {fieldLabel(category, entry.target)}: {entry.count}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <Button variant="outline" size="sm" onClick={() => { setAdjusting(true); setStep('mapping'); }}>
                  Ajustar mapeo
                </Button>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setStep('preview')}>Volver</Button>
              <Button disabled={startBlocked} onClick={() => setStep('confirm')}>
                Continuar
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {view === 'wizard' && step === 'confirm' && (
        <Card className="gap-4">
          <CardHeader>
            <CardTitle>Confirma la carga</CardTitle>
            <CardDescription>
              Las filas se cargan en segundo plano. Las que fallen quedan marcadas y se pueden
              reintentar sin volver a subir el archivo.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted-foreground">Archivo</dt>
                <dd className="font-mono text-xs break-all">{fileName}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Se carga como</dt>
                <dd>{CATEGORY_LABELS[category]}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Filas</dt>
                <dd>{preview.data?.total ?? '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Campos mapeados</dt>
                <dd>{mappedCount}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Columnas sin mapear</dt>
                <dd>{unmappedCount}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Prueba</dt>
                <dd>Superada</dd>
              </div>
            </dl>
            {startMutation.isError && (
              <p role="alert" className="text-sm text-destructive">
                {importErrorMessage(startMutation.error, 'No pudimos iniciar la carga. Inténtalo de nuevo.')}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={startMutation.isPending} onClick={() => setStep('test')}>
                Volver
              </Button>
              <Button
                disabled={startBlocked || startMutation.isPending}
                onClick={() => startMutation.mutate(fileId!)}
              >
                {startMutation.isPending ? 'Iniciando…' : 'Cargar archivo'}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {view === 'wizard' && (step === 'progress' || step === 'results') && trackedFile && (
        <Card className="gap-4">
          <CardHeader>
            <CardTitle>{step === 'progress' ? 'Cargando filas' : 'Resultado de la carga'}</CardTitle>
            <CardDescription>
              {trackedFile.name} · <Badge variant={FILE_STATUS_VARIANTS[trackedFile.status]}>
                {FILE_STATUS_LABELS[trackedFile.status]}
              </Badge>
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {step === 'progress' && (
              <>
                <div
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={trackedFile.row_count}
                  aria-valuenow={trackedFile.loaded_count + trackedFile.failed_count}
                  aria-label="Filas procesadas"
                  className="h-2 w-full bg-muted"
                >
                  <div
                    className="h-full bg-primary"
                    style={{
                      width: `${trackedFile.row_count === 0 ? 0 : Math.round(((trackedFile.loaded_count + trackedFile.failed_count) / trackedFile.row_count) * 100)}%`,
                    }}
                  />
                </div>
                <p className="text-sm text-muted-foreground">
                  {countsLabel(trackedFile.loaded_count, trackedFile.failed_count)} de {trackedFile.row_count}.
                  La página se actualiza sola.
                </p>
              </>
            )}

            {step === 'results' && (
              <>
                <FileResults
                  file={trackedFile}
                  rows={fileQuery.data?.rows ?? []}
                  retryPending={retryMutation.isPending}
                  onRetry={(scope) => retryMutation.mutate({ fileId: trackedFile.id, scope })}
                  onFixMapping={() => { setAdjusting(true); setTest(null); setStep('mapping'); }}
                />
                {retryMutation.isError && (
                  <p role="alert" className="text-sm text-destructive">
                    {importErrorMessage(retryMutation.error, 'No pudimos reintentar las filas.')}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button onClick={resetWizard}>Importar otro archivo</Button>
                  <Button variant="outline" onClick={() => setView('list')}>
                    Volver al historial
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {view === 'wizard' && (step === 'progress' || step === 'results') && !trackedFile && (
        <Card className="gap-4">
          <CardHeader>
            <CardTitle>{step === 'progress' ? 'Cargando filas' : 'Resultado de la carga'}</CardTitle>
          </CardHeader>
          <CardContent>
            <Skeleton label="Consultando el estado del archivo…" className="h-16" />
          </CardContent>
        </Card>
      )}

      {view === 'file' && (
        <Card className="gap-4">
          <CardHeader>
            <CardTitle>Detalle del archivo</CardTitle>
            {fileQuery.data && (
              <CardDescription>
                {fileQuery.data.file.name} · {CATEGORY_LABELS[fileQuery.data.file.category]}
              </CardDescription>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            {fileQuery.isPending && <Skeleton label="Cargando el archivo…" className="h-16" />}
            {fileQuery.isError && (
              <div role="alert" className="space-y-2 text-sm">
                <p>{importErrorMessage(fileQuery.error, 'No pudimos cargar el archivo.')}</p>
                <Button variant="outline" size="sm" onClick={() => void fileQuery.refetch()}>
                  Reintentar
                </Button>
              </div>
            )}
            {fileQuery.data && (
              <>
                <FileResults
                  file={fileQuery.data.file}
                  rows={[...fileQuery.data.rows, ...extraRows]}
                  retryPending={retryMutation.isPending}
                  onRetry={(scope) => retryMutation.mutate({ fileId: fileQuery.data.file.id, scope })}
                  onFixMapping={() => void fixMapping(fileQuery.data!.file)}
                  onLoadMore={
                    (cursor === null ? null : cursor ?? fileQuery.data.next_cursor)
                      ? () => void loadMoreRows()
                      : undefined
                  }
                  loadMorePending={false}
                />
                {retryMutation.isError && (
                  <p role="alert" className="text-sm text-destructive">
                    {importErrorMessage(retryMutation.error, 'No pudimos reintentar las filas.')}
                  </p>
                )}
                <Button variant="outline" onClick={() => setView('list')}>
                  Volver al historial
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
