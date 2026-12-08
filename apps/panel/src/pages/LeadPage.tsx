import { Navigate, useParams } from 'react-router';
import { LeadDetail } from '../features/inbox/LeadDetail';

export function LeadPage() {
  const { leadId } = useParams();
  if (!leadId) return <Navigate to="/conversaciones" replace />;
  return <LeadDetail leadId={leadId} />;
}
