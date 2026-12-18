import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { mcpServerList } from '@temari/contracts';
import { useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { Button } from '../../components/ui/button';
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Textarea } from '../../components/ui/textarea';
import { command } from '../../lib/api';
import { mcpServerErrorMessage } from './errors';
import { settingsKeys } from './keys';

type McpServer = z.output<typeof mcpServerList.output>['servers'][number];

function parseTools(raw: string): string[] {
  const seen = new Set<string>();
  const tools: string[] = [];
  for (const part of raw.split(/[\n,]+/)) {
    const tool = part.trim();
    if (!tool || seen.has(tool)) continue;
    seen.add(tool);
    tools.push(tool);
  }
  return tools;
}

function sameTools(tools: string[], stored: string[] | null): boolean {
  if (stored === null) return tools.length === 0;
  if (tools.length !== stored.length) return false;
  return tools.every((tool, index) => tool === stored[index]);
}

export function McpServerForm({ server, onDone, onCancel }: {
  server: McpServer | null;
  onDone: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(server?.name ?? '');
  const [url, setUrl] = useState(server?.url ?? '');
  const [key, setKey] = useState('');
  const [removeKey, setRemoveKey] = useState(false);
  const [toolsText, setToolsText] = useState(
    server?.tools === null || server?.tools === undefined ? '' : server.tools.join('\n'),
  );
  const [errors, setErrors] = useState<{
    name?: string;
    url?: string;
    key?: string;
    tools?: string;
  }>({});

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: settingsKeys.mcpServers });

  const create = useMutation({
    mutationFn: (input: { name: string; url: string; key?: string; tools?: string[] }) =>
      command('mcp_server.create', input),
    gcTime: 0,
    onSuccess: async () => {
      await invalidate();
      onDone();
    },
  });
  const update = useMutation({
    mutationFn: (input: {
      mcp_server_id: string;
      name?: string;
      url?: string;
      key?: string | null;
      tools?: string[] | null;
    }) => command('mcp_server.update', input),
    gcTime: 0,
    onSuccess: async () => {
      await invalidate();
      onDone();
    },
  });

  function cancel() {
    create.reset();
    update.reset();
    onCancel();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const next: { name?: string; url?: string; key?: string; tools?: string } = {};
    const nameValue = name.trim();
    const urlValue = url.trim();
    const keyValue = key.trim();
    const tools = parseTools(toolsText);

    if (!/^[\p{L}\p{N}._-]{1,40}$/u.test(nameValue)) {
      next.name = 'Usa de 1 a 40 letras, números, puntos, guiones o guiones bajos.';
    }
    try {
      const parsed = new URL(urlValue);
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        next.url = 'La URL debe usar http o https.';
      }
    } catch {
      next.url = 'Escribe una URL válida, por ejemplo https://ejemplo.com/mcp.';
    }
    if (!removeKey && keyValue !== '' && (
      keyValue.length < 8 || keyValue.length > 4096 || /\s/.test(keyValue)
    )) {
      next.key = 'La clave debe tener entre 8 y 4096 caracteres y sin espacios.';
    }
    if (tools.some((tool) => tool.length > 64)) {
      next.tools = 'Cada herramienta debe tener como máximo 64 caracteres.';
    } else if (tools.length > 50) {
      next.tools = 'Puedes indicar como máximo 50 herramientas.';
    }

    setErrors(next);
    if (Object.keys(next).length > 0) return;

    if (!server) {
      const input: { name: string; url: string; key?: string; tools?: string[] } = {
        name: nameValue,
        url: urlValue,
      };
      if (keyValue !== '') input.key = keyValue;
      if (tools.length > 0) input.tools = tools;
      create.mutate(input);
      return;
    }

    const patch: {
      name?: string;
      url?: string;
      key?: string | null;
      tools?: string[] | null;
    } = {};
    if (nameValue !== server.name) patch.name = nameValue;
    if (urlValue !== server.url) patch.url = urlValue;
    if (removeKey) {
      if (server.key_last4 !== null) patch.key = null;
    } else if (keyValue !== '') {
      patch.key = keyValue;
    }
    if (!sameTools(tools, server.tools)) {
      patch.tools = tools.length === 0 ? null : tools;
    }
    if (Object.keys(patch).length === 0) {
      onDone();
      return;
    }
    update.mutate({ mcp_server_id: server.mcp_server_id, ...patch });
  }

  const mutationError = create.error ?? update.error;
  const pending = create.isPending || update.isPending;
  const error = mutationError
    ? mcpServerErrorMessage(mutationError, 'No pudimos guardar el servidor MCP. Inténtalo de nuevo.')
    : null;

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{server ? 'Editar servidor MCP' : 'Agregar servidor MCP'}</DialogTitle>
        <DialogDescription>
          Conecta tu servidor MCP para que el asistente use sus herramientas.
        </DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={submit} noValidate>
        <div className="space-y-1">
          <Label htmlFor="mcp-name">Nombre</Label>
          <Input
            id="mcp-name"
            autoFocus
            value={name}
            maxLength={40}
            placeholder="mi-crm"
            onChange={(event) => setName(event.target.value)}
            aria-invalid={Boolean(errors.name)}
            aria-describedby={errors.name ? 'mcp-name-error' : undefined}
          />
          {errors.name && (
            <p id="mcp-name-error" role="alert" className="text-sm text-destructive">{errors.name}</p>
          )}
        </div>
        <div className="space-y-1">
          <Label htmlFor="mcp-url">URL</Label>
          <Input
            id="mcp-url"
            type="url"
            className="font-mono text-xs md:text-xs"
            value={url}
            placeholder="https://ejemplo.com/mcp"
            onChange={(event) => setUrl(event.target.value)}
            aria-invalid={Boolean(errors.url)}
            aria-describedby={errors.url ? 'mcp-url-error' : undefined}
          />
          {errors.url && (
            <p id="mcp-url-error" role="alert" className="text-sm text-destructive">{errors.url}</p>
          )}
        </div>
        <div className="space-y-1">
          <Label htmlFor="mcp-key">Clave</Label>
          <Input
            id="mcp-key"
            type="password"
            autoComplete="new-password"
            value={key}
            disabled={removeKey}
            placeholder={server?.key_last4 ? `Guardada (…${server.key_last4})` : 'Opcional'}
            onChange={(event) => setKey(event.target.value)}
            aria-invalid={Boolean(errors.key)}
            aria-describedby={errors.key ? 'mcp-key-error' : 'mcp-key-hint'}
          />
          <p id="mcp-key-hint" className="text-xs text-muted-foreground">
            {server
              ? server.key_last4
                ? 'Déjala vacía para conservar la clave guardada.'
                : 'Opcional. Se guarda cifrada y solo mostramos los últimos 4 caracteres.'
              : 'Opcional. Se guarda cifrada y solo mostramos los últimos 4 caracteres.'}
          </p>
          {errors.key && (
            <p id="mcp-key-error" role="alert" className="text-sm text-destructive">{errors.key}</p>
          )}
          {server?.key_last4 && (
            <Label
              htmlFor="mcp-remove-key"
              className="flex cursor-pointer items-center gap-2 font-normal"
            >
              <input
                id="mcp-remove-key"
                type="checkbox"
                className="size-4 shrink-0"
                checked={removeKey}
                onChange={(event) => {
                  setRemoveKey(event.target.checked);
                  if (event.target.checked) setKey('');
                }}
              />
              Quitar clave
            </Label>
          )}
        </div>
        <div className="space-y-1">
          <Label htmlFor="mcp-tools">Herramientas</Label>
          <Textarea
            id="mcp-tools"
            rows={4}
            value={toolsText}
            placeholder={'buscar_propiedades\ndisponibilidad'}
            onChange={(event) => setToolsText(event.target.value)}
            aria-invalid={Boolean(errors.tools)}
            aria-describedby={errors.tools ? 'mcp-tools-error' : 'mcp-tools-hint'}
          />
          <p id="mcp-tools-hint" className="text-xs text-muted-foreground">
            Una por línea o separadas por coma. Déjala vacía para permitir todas las herramientas.
          </p>
          {errors.tools && (
            <p id="mcp-tools-error" role="alert" className="text-sm text-destructive">{errors.tools}</p>
          )}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={cancel}>Cancelar</Button>
          <Button type="submit" disabled={pending}>
            {pending
              ? (server ? 'Guardando…' : 'Creando…')
              : (server ? 'Guardar cambios' : 'Agregar servidor')}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
