import { useSearchParams, useParams } from 'react-router';
import { PropertyForm } from '../features/inventory/PropertyForm';

export function PropertyPage() {
  const { propertyId } = useParams();
  const [params] = useSearchParams();
  if (propertyId) {
    // key: al pasar de crear a editar, el formulario se reinicia con la propiedad guardada.
    return <PropertyForm key={propertyId} mode="edit" propertyId={propertyId} />;
  }
  return (
    <PropertyForm
      mode="create"
      prefill={{
        parent_id: params.get('parent_id') ?? undefined,
        project_id: params.get('project_id') ?? undefined,
      }}
    />
  );
}
