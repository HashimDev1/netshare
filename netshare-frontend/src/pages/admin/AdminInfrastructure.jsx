import AdminLayout from "../../layouts/AdminLayout";
import InfrastructureIntegrationsPanel from "../../components/admin/InfrastructureIntegrationsPanel";

export default function AdminInfrastructure() {
  return (
    <AdminLayout>
      <div className="admin-panel" style={{ padding: 24 }}>
        <InfrastructureIntegrationsPanel isAdmin />
      </div>
    </AdminLayout>
  );
}
