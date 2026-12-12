import { useEffect } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { z } from 'zod';
import type { PropertyKind, PropertyStatus } from '@temari/contracts';
import { propertyList, projectList } from '@temari/contracts';
import { query } from '../../lib/api';
import { inventoryKeys } from './keys';

const PAGE_SIZE = 100;

/** 'none' filtra raíces sin proyecto; una uuid filtra por proyecto. */
export type InventoryFilters = {
  kind?: PropertyKind;
  status?: PropertyStatus;
  project_id?: string;
};

export type InventoryProperty = z.output<(typeof propertyList)['output']>['items'][number];
export type InventoryProject = z.output<(typeof projectList)['output']>['items'][number];

export type InventoryNode = InventoryProperty & { children: InventoryNode[] };
export type InventoryGroup = { project: InventoryProject | null; roots: InventoryNode[] };

/**
 * Árbol cliente: property.list paginado hasta el final + project.list, unidos
 * en proyectos → raíces (sin padre) → hijos (por parent_id). shortcut: árbol
 * cliente sobre la lista completa, filtro de parent_id / expansión perezosa
 * cuando los inventarios pasen de ~1000 filas.
 */
export function useInventory(filters: InventoryFilters) {
  const properties = useInfiniteQuery({
    queryKey: inventoryKeys.list,
    queryFn: ({ pageParam }) => query('property.list', { cursor: pageParam, limit: PAGE_SIZE }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const projects = useInfiniteQuery({
    queryKey: inventoryKeys.projects,
    queryFn: ({ pageParam }) => query('project.list', { cursor: pageParam, limit: PAGE_SIZE }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });

  // Paginar hasta el final: property.list trae 100 filas por página y el árbol
  // necesita la lista completa.
  useEffect(() => {
    if (properties.hasNextPage && !properties.isFetchingNextPage) void properties.fetchNextPage();
  }, [properties]);
  useEffect(() => {
    if (projects.hasNextPage && !projects.isFetchingNextPage) void projects.fetchNextPage();
  }, [projects]);

  const items = (properties.data?.pages ?? []).flatMap((page) => page.items);
  const allProjects = (projects.data?.pages ?? []).flatMap((page) => page.items);

  // Armar el árbol completo primero, después filtrar: un padre puede llegar
  // después de su hijo en la lista (orden por updated_at).
  const byId = new Map(items.map((item) => [item.id, { ...item, children: [] as InventoryNode[] }]));
  const roots: InventoryNode[] = [];
  for (const item of items) {
    const node = byId.get(item.id)!;
    const parent = item.parent_id ? byId.get(item.parent_id) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  // Un nodo pasa el filtro si coincide o si algún descendiente coincide; un
  // nodo que coincide conserva todo su subárbol.
  const matches = (node: InventoryProperty): boolean => {
    if (filters.kind && node.kind !== filters.kind) return false;
    if (filters.status && node.status !== filters.status) return false;
    if (filters.project_id === 'none') return node.project_id === null;
    if (filters.project_id && node.project_id !== filters.project_id) return false;
    return true;
  };
  const keepNode = (node: InventoryNode): InventoryNode | null => {
    if (matches(node)) return node;
    const children = node.children
      .map(keepNode)
      .filter((child): child is InventoryNode => child !== null);
    return children.length > 0 ? { ...node, children } : null;
  };

  const filteredRoots = roots
    .map(keepNode)
    .filter((root): root is InventoryNode => root !== null);

  const groups: InventoryGroup[] = [
    ...allProjects.map((project) => ({
      project,
      roots: filteredRoots.filter((root) => root.project_id === project.id),
    })),
    { project: null, roots: filteredRoots.filter((root) => root.project_id === null) },
  ].filter((group) => group.roots.length > 0);

  return {
    groups,
    projects: allProjects,
    isPending: properties.isPending || projects.isPending || properties.hasNextPage || projects.hasNextPage,
    isError: properties.isError || projects.isError,
    error: properties.error ?? projects.error,
    refetch: () => {
      void properties.refetch();
      void projects.refetch();
    },
  };
}
