import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CsvMapping, CsvTarget } from '@temari/contracts';
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Link } from 'react-router';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Dialog } from '../components/ui/dialog';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select';
import { command } from '../lib/api';
import { cn } from '../lib/utils';
import { ColumnMappingRow } from '../features/import/ColumnMappingRow';
import { MappedPreview } from '../features/import/MappedPreview';
import { SaveMappingDialog } from '../features/import/SaveMappingDialog';
import { SavedMappings } from '../features/import/SavedMappings';
import { parseHeaderRow } from '../features/import/csv-headers';
import { importErrorMessage } from '../features/import/errors';
import { fetchCsvMappings, importKeys } from '../features/import/keys';
import {
  buildMapping,
  fieldsForTarget,
  fieldsFromMapping,
  mappingIssues,
  type FieldDraft,
} from '../features/import/mapping';
import { useDebounced } from '../features/import/useDebounced';

type Step = 'upload' | 'mapping' | 'confirm' | 'done';

const STEPS: { id: Step; label: string }[] = [
  { id: 'upload', label: 'Subir archivo' },
  { id: 'mapping', label: 'Mapear columnas' },
  { id: 'confirm', label: 'Confirmar e importar' },
];

const targetLabels: Record<CsvTarget, string> = { lead: 'Leads', property: 'Propiedades' };

/** Mismo límite que el contrato `csv.import` (5 MB de texto). */
const MAX_CSV_CHARS = 5_000_000;
const NONE = 'none';

export function ImportPage() {
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step>('upload');
  const [fileName, setFileName] = useState('');
  const [csvText, setCsvText] = useState('');
  const [fileVersion, setFileVersion] = useState(0);
  const [target, setTarget] = useState<CsvTarget>('lead');
  const [columns, setColumns] = useState<string[]>([]);
  const [fields, setFields] = useState<FieldDraft[]>([]);
  const [savedMappingId, setSavedMappingId] = useState<string>(NONE);
  const [fileError, setFileError] = useState<string | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Al cambiar de paso el foco entra al título: lectores de pantalla anuncian el paso nuevo.
  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  const mappings = useQuery({ queryKey: importKeys.mappings, queryFn: () => fetchCsvMappings() });
  const savedForTarget = (mappings.data?.items ?? []).filter((item) => item.target === target);

  const mapping = useMemo(() => buildMapping(fields), [fields]);
  const issues = useMemo(() => mappingIssues(fields), [fields]);

  // Una sola consulta por mapeo estable: no se golpea la API en cada tecla.
  const mappingKey = useMemo(() => JSON.stringify(mapping), [mapping]);
  const debouncedKey = useDebounced(mappingKey, 400);
  const debouncedMapping = useMemo(
    () => JSON.parse(debouncedKey) as CsvMapping,
    [debouncedKey],
  );

  const preview = useQuery({
    queryKey: importKeys.preview(`${target}|${fileVersion}|${debouncedKey}`),
    queryFn: () => command('csv.preview', {
      target,
      csv: csvText,
      mapping: debouncedMapping,
      trace: true,
    }),
    enabled:
      (step === 'mapping' || step === 'confirm') &&
      csvText !== '' &&
      mapping.fields.length > 0 &&
      issues.length === 0,
    retry: false,
    staleTime: Infinity,
  });

  const importMutation = useMutation({
    mutationFn: (input: { target: CsvTarget; csv: string; mapping: CsvMapping }) =>
      command('csv.import', input),
    gcTime: 0,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['lead.list'] });
      setStep('done');
    },
  });

  async function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileError(null);
    setSavedMappingId(NONE);
    setSavedNotice(null);
    const text = await file.text();
    if (text.length > MAX_CSV_CHARS) {
      setFileError('El archivo supera los 5 MB. Divide el CSV en partes más pequeñas.');
      return;
    }
    const headers = parseHeaderRow(text);
    if (headers.length === 0) {
      setFileError('No encontramos la fila de encabezados del CSV.');
      return;
    }
    setFileName(file.name);
    setCsvText(text);
    setColumns(headers);
    setFields(fieldsForTarget(target, headers));
    setFileVersion((current) => current + 1);
    importMutation.reset();
  }

  function onTargetChange(next: CsvTarget) {
    setTarget(next);
    setSavedMappingId(NONE);
    setFields(fieldsForTarget(next, columns));
    setSavedNotice(null);
  }

  function onSavedMappingChange(value: string) {
    setSavedMappingId(value);
    setSavedNotice(null);
    if (value === NONE) return;
    const saved = savedForTarget.find((item) => item.id === value);
    if (saved) setFields(fieldsFromMapping(target, saved.mapping));
  }

  function updateField(index: number, next: FieldDraft) {
    setFields((current) => current.map((field, position) => (position === index ? next : field)));
  }

  function reset() {
    setStep('upload');
    setFileName('');
    setCsvText('');
    setColumns([]);
    setFields([]);
    setSavedMappingId(NONE);
    setFileError(null);
    setSavedNotice(null);
    importMutation.reset();
  }

  const rowErrors = preview.data?.sample.filter((row) => row.errors.length > 0).length ?? 0;
  const sampleRow = preview.data?.sample[0];
  const sampleFresh = preview.isPending || preview.isFetching;
  const columnErrors = preview.data?.column_errors ?? [];
  const blocked = issues.length > 0 || !preview.data || columnErrors.length > 0 || rowErrors > 0;
  const importError = importMutation.error
    ? importErrorMessage(importMutation.error, 'No pudimos importar el archivo. Inténtalo de nuevo.')
    : null;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-normal">Importaciones</h1>
        <p className="text-sm text-muted-foreground">
          Sube un CSV de leads o propiedades, mapea sus columnas y revísalo antes de importar.
        </p>
      </div>

      <ol aria-label="Pasos de la importación" className="flex flex-wrap gap-2 text-sm">
        {STEPS.map((item, index) => {
          const active = item.id === step;
          return (
            <li
              key={item.id}
              aria-current={active ? 'step' : undefined}
              className={cn(
                'flex items-center gap-2 border border-border px-2 py-1 text-muted-foreground',
                active && 'border-foreground bg-background font-semibold text-foreground',
              )}
            >
              <span aria-hidden="true" className="font-mono text-xs">{index + 1}</span>
              {item.label}
            </li>
          );
        })}
      </ol>

      <h2 ref={headingRef} tabIndex={-1} className="sr-only">
        {step === 'done' ? 'Importación terminada' : STEPS.find((item) => item.id === step)?.label}
      </h2>

      {step === 'upload' && (
        <Card className="gap-4">
          <CardHeader>
            <CardTitle>1. Sube tu archivo</CardTitle>
            <CardDescription>
              CSV con encabezados en la primera fila. Hasta 5000 filas y 5 MB.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1">
              <Label htmlFor="csv-file">Archivo CSV</Label>
              <Input
                id="csv-file"
                type="file"
                accept=".csv,text/csv"
                aria-invalid={Boolean(fileError)}
                aria-describedby={fileError ? 'csv-file-error' : undefined}
                onChange={(event) => void onFileChange(event)}
              />
              {fileName && (
                <p className="text-xs text-muted-foreground">
                  {fileName} · {columns.length} {columns.length === 1 ? 'columna' : 'columnas'}
                </p>
              )}
              {fileError && (
                <p id="csv-file-error" role="alert" className="text-sm text-destructive">{fileError}</p>
              )}
            </div>

            <div className="space-y-1">
              <Label htmlFor="csv-target">Importar como</Label>
              <Select value={target} onValueChange={(value) => onTargetChange(value as CsvTarget)}>
                <SelectTrigger id="csv-target" size="sm" className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="lead">Leads</SelectItem>
                  <SelectItem value="property">Propiedades</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="csv-saved-mapping">Mapeo guardado (opcional)</Label>
              <Select value={savedMappingId} onValueChange={onSavedMappingChange}>
                <SelectTrigger
                  id="csv-saved-mapping"
                  size="sm"
                  className="w-72"
                  disabled={mappings.isPending || savedForTarget.length === 0}
                >
                  <SelectValue placeholder="Sin mapeo guardado" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Sin mapeo guardado</SelectItem>
                  {savedForTarget.map((item) => (
                    <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {mappings.isPending && <p className="text-xs text-muted-foreground">Cargando mapeos…</p>}
              {mappings.isError && (
                <p role="alert" className="text-sm text-destructive">
                  No pudimos cargar tus mapeos guardados.
                </p>
              )}
              {mappings.data && savedForTarget.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  Aún no tienes mapeos guardados para {targetLabels[target].toLowerCase()}.
                </p>
              )}
            </div>

            <Button disabled={csvText === ''} onClick={() => setStep('mapping')}>
              Continuar
            </Button>
          </CardContent>
        </Card>
      )}

      {step === 'mapping' && (
        <Card className="gap-4">
          <CardHeader>
            <CardTitle>2. Mapea los campos</CardTitle>
            <CardDescription>
              Elige qué columna de {fileName || 'tu archivo'} alimenta cada campo de{' '}
              {targetLabels[target].toLowerCase()}. Las columnas que no elijas se guardan sin
              perder su valor.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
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

            {savedNotice && (
              <p role="status" className="text-sm text-muted-foreground">{savedNotice}</p>
            )}

            <ul aria-label="Campos de destino" className="space-y-2">
              {fields.map((field, index) => (
                <ColumnMappingRow
                  key={field.target}
                  field={field}
                  target={target}
                  columns={columns}
                  trace={sampleRow?.trace?.[field.target]}
                  sampleLoading={sampleFresh}
                  sampleError={sampleRow?.errors.find((error) =>
                    error.startsWith(`${field.target}:`),
                  )}
                  onChange={(next) => updateField(index, next)}
                />
              ))}
            </ul>

            <section aria-label="Vista previa" className="space-y-2">
              <h3 className="text-sm font-semibold">Vista previa de los valores mapeados</h3>
              <MappedPreview
                data={preview.data}
                fields={fields}
                target={target}
                isPending={preview.isPending && issues.length === 0}
                isError={preview.isError}
                error={preview.error}
                onRetry={() => void preview.refetch()}
              />
              {rowErrors > 0 && (
                <p role="alert" className="text-sm text-destructive">
                  Hay filas con errores de transformación. Corrige el mapeo antes de importar.
                </p>
              )}
            </section>

            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setStep('upload')}>Volver</Button>
              <Button
                variant="outline"
                disabled={issues.length > 0}
                onClick={() => setSaveOpen(true)}
              >
                Guardar mapeo
              </Button>
              <Button disabled={blocked || preview.isFetching} onClick={() => setStep('confirm')}>
                Continuar
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {step === 'confirm' && (
        <Card className="gap-4">
          <CardHeader>
            <CardTitle>3. Confirma la importación</CardTitle>
            <CardDescription>Revisa el resumen antes de escribir en tu cuenta.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted-foreground">Archivo</dt>
                <dd className="font-mono text-xs break-all">{fileName}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Se importa como</dt>
                <dd>{targetLabels[target]}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Filas en el archivo</dt>
                <dd>{preview.data?.row_count ?? '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Campos mapeados</dt>
                <dd>{mapping.fields.length}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Columnas sin mapear</dt>
                <dd>{preview.data?.unmapped.length ?? 0}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Filas con errores en la muestra</dt>
                <dd>{rowErrors}</dd>
              </div>
            </dl>
            <p className="text-sm text-muted-foreground">
              Las filas con errores de transformación se omiten; las que ya se importaron antes
              también cuentan como omitidas.
            </p>
            {importError && <p role="alert" className="text-sm text-destructive">{importError}</p>}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={importMutation.isPending}
                onClick={() => setStep('mapping')}
              >
                Volver
              </Button>
              <Button
                disabled={importMutation.isPending}
                onClick={() => importMutation.mutate({ target, csv: csvText, mapping })}
              >
                {importMutation.isPending ? 'Importando…' : 'Importar'}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {step === 'done' && (
        <Card className="gap-4">
          <CardHeader>
            <CardTitle>Importación terminada</CardTitle>
            <CardDescription>
              {fileName} se está procesando en segundo plano.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm">
              Se importaron {importMutation.data?.imported ?? 0}{' '}
              {importMutation.data?.imported === 1 ? 'fila' : 'filas'} y se omitieron{' '}
              {importMutation.data?.skipped ?? 0}.
            </p>
            {importMutation.data && importMutation.data.imported === 0 && (
              <p role="status" className="text-sm text-muted-foreground">
                No se importó ninguna fila: revisa el mapeo y los valores del archivo.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button onClick={reset}>Importar otro archivo</Button>
              {target === 'lead' && (
                <Button variant="outline" asChild>
                  <Link to="/conversaciones">Ver conversaciones</Link>
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      <SavedMappings />

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        {saveOpen && (
          <SaveMappingDialog
            target={target}
            mapping={mapping}
            suggestedName={fileName.replace(/\.csv$/i, '')}
            onCancel={() => setSaveOpen(false)}
            onSaved={(name) => {
              setSaveOpen(false);
              setSavedNotice(`Mapeo guardado como ${name}.`);
            }}
          />
        )}
      </Dialog>
    </div>
  );
}
